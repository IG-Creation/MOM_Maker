import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeetingCaptureEngine, MissingMeetingAudioError } from '../services/capture';
import type { AudioSegmentRecord } from '../types/mom';

class MockTrack {
  kind: 'audio' | 'video';
  label: string;
  stopped = false;
  private listeners = new Map<string, Array<() => void>>();

  constructor(kind: 'audio' | 'video', label = 'Mock Track') {
    this.kind = kind;
    this.label = label;
  }

  addEventListener(event: string, cb: () => void) {
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
  }

  stop() {
    this.stopped = true;
  }

  triggerEnded() {
    for (const cb of this.listeners.get('ended') ?? []) {
      cb();
    }
  }
}

class MockMediaStream {
  private tracks: MockTrack[];
  constructor(tracks: MockTrack[]) {
    this.tracks = tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  getTracks() {
    return this.tracks;
  }
}

class MockMediaRecorder {
  static isTypeSupported = vi.fn(() => true);
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  ondataavailable: ((ev: BlobEvent) => void) | null = null;
  onstop: (() => void) | null = null;

  start() {
    this.state = 'recording';
  }

  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    const chunk = new Blob(['captured-audio-bytes'], { type: this.mimeType });
    this.ondataavailable?.({ data: chunk } as BlobEvent);
    this.onstop?.();
  }
}

class MockAudioContext {
  state: AudioContextState = 'running';
  resume = vi.fn(async () => {
    this.state = 'running';
  });
  close = vi.fn(async () => {
    this.state = 'closed';
  });
  createMediaStreamSource = vi.fn(() => ({
    connect: vi.fn()
  }));
  createGain = vi.fn(() => ({
    gain: { value: 1 },
    connect: vi.fn()
  }));
  createAnalyser = vi.fn(() => ({
    fftSize: 512,
    getFloatTimeDomainData: (arr: Float32Array) => {
      arr.fill(0.05);
    }
  }));
  createMediaStreamDestination = vi.fn(() => ({
    stream: new MockMediaStream([new MockTrack('audio', 'Mixed Stream')])
  }));
}

describe('MeetingCaptureEngine multi-source audio capture & failure prevention', () => {
  beforeEach(() => {
    vi.stubGlobal('MediaStream', MockMediaStream);
    vi.stubGlobal('MediaRecorder', MockMediaRecorder);
    vi.stubGlobal('AudioContext', MockAudioContext);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('rejects immediately with MissingMeetingAudioError when screen share has zero audio tracks', async () => {
    const videoOnlyTrack = new MockTrack('video', 'Teams Window');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getDisplayMedia: vi.fn(async () => new MockMediaStream([videoOnlyTrack])),
        getUserMedia: vi.fn(async () => new MockMediaStream([new MockTrack('audio', 'Mic')]))
      }
    });

    const engine = new MeetingCaptureEngine({
      meetingId: 'mtg_test',
      mode: 'meeting_and_mic',
      segmentIntervalSec: 60,
      callbacks: {
        onDiagnostics: vi.fn(),
        onTick: vi.fn(),
        onSegmentReady: vi.fn()
      }
    });

    await expect(engine.start()).rejects.toBeInstanceOf(MissingMeetingAudioError);
    expect(videoOnlyTrack.stopped).toBe(true);
  });

  it('captures meeting + mic audio, emits valid segment on pause/stop, and cleans up streams', async () => {
    const displayAudio = new MockTrack('audio', 'Google Meet Tab');
    const displayVideo = new MockTrack('video', 'Google Meet Video');
    const micAudio = new MockTrack('audio', 'USB Mic');

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getDisplayMedia: vi.fn(async () => new MockMediaStream([displayVideo, displayAudio])),
        getUserMedia: vi.fn(async () => new MockMediaStream([micAudio]))
      }
    });

    const segments: AudioSegmentRecord[] = [];
    const engine = new MeetingCaptureEngine({
      meetingId: 'mtg_live',
      mode: 'meeting_and_mic',
      segmentIntervalSec: 120,
      callbacks: {
        onDiagnostics: vi.fn(),
        onTick: vi.fn(),
        onSegmentReady: (seg) => segments.push(seg)
      }
    });

    await engine.start();
    await engine.pause();
    expect(segments).toHaveLength(1);

    await engine.resume();
    await engine.stop();
    expect(segments).toHaveLength(2);
    expect(displayAudio.stopped).toBe(true);
    expect(micAudio.stopped).toBe(true);
  });

  it('gracefully saves segment and notifies when screen share ends externally', async () => {
    const displayAudio = new MockTrack('audio', 'Teams Screen');
    const displayVideo = new MockTrack('video', 'Teams Screen Video');

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getDisplayMedia: vi.fn(async () => new MockMediaStream([displayVideo, displayAudio])),
        getUserMedia: vi.fn(async () => {
          throw new Error('Mic denied');
        })
      }
    });

    const segments: AudioSegmentRecord[] = [];
    const onWarning = vi.fn();
    const onExternalStop = vi.fn();

    const engine = new MeetingCaptureEngine({
      meetingId: 'mtg_ext',
      mode: 'meeting_and_mic',
      segmentIntervalSec: 120,
      callbacks: {
        onDiagnostics: vi.fn(),
        onTick: vi.fn(),
        onSegmentReady: (seg) => segments.push(seg),
        onWarning,
        onExternalStop
      }
    });

    await engine.start();
    expect(onWarning).toHaveBeenCalledWith(
      expect.stringContaining('Could not access microphone')
    );

    displayAudio.triggerEnded();
    await new Promise((r) => setTimeout(r, 20));

    expect(segments).toHaveLength(1);
    expect(onExternalStop).toHaveBeenCalledTimes(1);
  });
});
