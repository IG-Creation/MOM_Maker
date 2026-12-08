import type {
  AudioCaptureMode,
  AudioSegmentRecord,
  CaptureDiagnostics,
  TranscriptLine
} from '../types/mom';
import { selectPreferredRecorderMimeType } from '../utils/audio';
import { createId, formatDuration } from '../utils/time';

export class MissingMeetingAudioError extends Error {
  constructor(
    message = 'No meeting audio track was detected. Please select a Browser Tab (e.g. Google Meet) or Entire Screen and turn ON "Share audio" / "Share system audio".'
  ) {
    super(message);
    this.name = 'MissingMeetingAudioError';
  }
}

export interface CaptureEngineCallbacks {
  onDiagnostics: (diag: CaptureDiagnostics) => void;
  onTick: (elapsedSec: number) => void;
  onSegmentReady: (segment: AudioSegmentRecord) => void;
  onLiveCaption?: (line: TranscriptLine) => void;
  onInterimCaption?: (text: string) => void;
  onWarning?: (message: string) => void;
  onExternalStop?: (reason: string) => void;
}

interface ActiveRecorderHandle {
  recorder: MediaRecorder;
  chunks: Blob[];
  segmentIndex: number;
  startOffsetSec: number;
  startedAtMs: number;
  maxPeak: number;
  rmsSamples: number[];
  mimeType: string;
}

function readAnalyserLevel(analyser: AnalyserNode | null): number {
  if (!analyser) return 0;
  const buf = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / buf.length);
}

export class MeetingCaptureEngine {
  private readonly meetingId: string;
  private readonly mode: AudioCaptureMode;
  private readonly segmentIntervalSec: number;
  private readonly callbacks: CaptureEngineCallbacks;

  private audioCtx: AudioContext | null = null;
  private displayStream: MediaStream | null = null;
  private micStream: MediaStream | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private displayAnalyser: AnalyserNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private micGain: GainNode | null = null;

  private activeRecorder: ActiveRecorderHandle | null = null;
  private nextSegmentIndex = 0;
  private elapsedSec = 0;
  private isPaused = false;
  private isStopping = false;
  private micMuted = false;
  private silenceAccumulatedMs = 0;
  private sourceLabel = '';

  private meterTimer: ReturnType<typeof setInterval> | null = null;
  private rotationTimer: ReturnType<typeof setTimeout> | null = null;
  private overlapTimer: ReturnType<typeof setTimeout> | null = null;
  private speechRecognition: { stop?: () => void } | null = null;

  constructor(options: {
    meetingId: string;
    mode: AudioCaptureMode;
    segmentIntervalSec: number;
    initialElapsedSec?: number;
    initialSegmentIndex?: number;
    callbacks: CaptureEngineCallbacks;
  }) {
    this.meetingId = options.meetingId;
    this.mode = options.mode;
    this.segmentIntervalSec = Math.max(15, options.segmentIntervalSec);
    this.elapsedSec = Math.max(0, options.initialElapsedSec ?? 0);
    this.nextSegmentIndex = Math.max(0, options.initialSegmentIndex ?? 0);
    this.callbacks = options.callbacks;
  }

  async start(enableLiveMicCaptions = false): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
      throw new Error('MediaDevices API is unavailable in this browser.');
    }

    const needMeeting = this.mode === 'meeting_and_mic' || this.mode === 'meeting_only';
    const needMic = this.mode === 'meeting_and_mic' || this.mode === 'mic_only';

    if (needMeeting) {
      if (typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
        throw new Error(
          'Tab/System audio capture (getDisplayMedia) is not supported in this browser. Use Chrome or Edge on desktop, or switch to Microphone Only / Upload Audio.'
        );
      }

      this.displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 360 },
          frameRate: { ideal: 2, max: 5 }
        },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        },
        // Chrome/Edge flag to keep playing meeting audio to user speakers
        ...({ suppressLocalAudioPlayback: false } as Record<string, unknown>)
      } as DisplayMediaStreamOptions);

      const audioTracks = this.displayStream.getAudioTracks();
      if (audioTracks.length === 0) {
        this.stopAllStreams();
        throw new MissingMeetingAudioError();
      }

      const trackLabel = audioTracks[0].label || 'Shared Screen / Tab Audio';
      this.sourceLabel = trackLabel;

      const handleExternalStop = () => {
        if (!this.isStopping) {
          void this.handleExternalStreamEnded();
        }
      };
      audioTracks[0].addEventListener('ended', handleExternalStop, { once: true });
      const videoTrack = this.displayStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.addEventListener('ended', handleExternalStop, { once: true });
      }
    }

    if (needMic) {
      if (typeof navigator.mediaDevices.getUserMedia !== 'function') {
        if (!needMeeting) {
          throw new Error('Microphone capture (getUserMedia) is unavailable in this browser.');
        }
        this.callbacks.onWarning?.(
          'Microphone API unavailable; continuing with Meeting Audio only.'
        );
      } else {
        try {
          this.micStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true
            }
          });
          if (!this.sourceLabel) {
            this.sourceLabel = this.micStream.getAudioTracks()[0]?.label || 'Microphone';
          }
        } catch (err) {
          if (!needMeeting) {
            throw err;
          }
          this.callbacks.onWarning?.(
            'Could not access microphone; continuing with Meeting Audio only.'
          );
        }
      }
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      this.stopAllStreams();
      throw new Error('Web Audio API (AudioContext) is unavailable in this browser.');
    }

    this.audioCtx = new AudioCtx();
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }

    this.destination = this.audioCtx.createMediaStreamDestination();

    // Soft dynamics compressor evens out quiet remote/mic voices without clipping
    let mixInput: AudioNode = this.destination;
    if (typeof this.audioCtx.createDynamicsCompressor === 'function') {
      const compressor = this.audioCtx.createDynamicsCompressor();
      compressor.threshold.value = -24;
      compressor.knee.value = 20;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.15;
      compressor.connect(this.destination);
      mixInput = compressor;
    }

    if (this.displayStream && this.displayStream.getAudioTracks().length > 0) {
      const displayOnlyStream = new MediaStream(this.displayStream.getAudioTracks());
      const displaySource = this.audioCtx.createMediaStreamSource(displayOnlyStream);
      const displayGain = this.audioCtx.createGain();
      displayGain.gain.value = 1.0;
      this.displayAnalyser = this.audioCtx.createAnalyser();
      this.displayAnalyser.fftSize = 512;
      displaySource.connect(this.displayAnalyser);
      displaySource.connect(displayGain);
      displayGain.connect(mixInput);
    }

    if (this.micStream && this.micStream.getAudioTracks().length > 0) {
      const micSource = this.audioCtx.createMediaStreamSource(this.micStream);
      this.micGain = this.audioCtx.createGain();
      this.micGain.gain.value = this.micMuted ? 0 : 1.0;
      this.micAnalyser = this.audioCtx.createAnalyser();
      this.micAnalyser.fftSize = 512;
      micSource.connect(this.micAnalyser);
      micSource.connect(this.micGain);
      this.micGain.connect(mixInput);
    }

    this.startSegmentRecording();
    this.startMetersAndClock();

    if (enableLiveMicCaptions && this.micStream) {
      this.startSpeechRecognitionCompanion();
    }
  }

  private startSegmentRecording(): MediaRecorder {
    if (!this.destination) {
      throw new Error('Audio destination stream is not initialized.');
    }

    const preferredMime = selectPreferredRecorderMimeType();
    const options: MediaRecorderOptions = preferredMime
      ? { mimeType: preferredMime, audioBitsPerSecond: 128000 }
      : { audioBitsPerSecond: 128000 };

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(this.destination.stream, options);
    } catch {
      recorder = new MediaRecorder(this.destination.stream);
    }

    const segmentIndex = this.nextSegmentIndex++;
    const handle: ActiveRecorderHandle = {
      recorder,
      chunks: [],
      segmentIndex,
      startOffsetSec: this.elapsedSec,
      startedAtMs: Date.now(),
      maxPeak: 0,
      rmsSamples: [],
      mimeType: recorder.mimeType || preferredMime || 'audio/webm'
    };

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        handle.chunks.push(ev.data);
      }
    };

    this.activeRecorder = handle;
    recorder.start(1000);
    this.scheduleNextRotation(handle);
    return recorder;
  }

  private scheduleNextRotation(currentHandle: ActiveRecorderHandle): void {
    this.clearRotationTimers();
    const intervalMs = this.segmentIntervalSec * 1000;
    const overlapLeadMs = Math.min(2500, Math.floor(intervalMs * 0.15));

    this.overlapTimer = setTimeout(() => {
      if (this.isPaused || this.isStopping || this.activeRecorder !== currentHandle) {
        return;
      }

      // Attempt zero-gap overlapping handoff; fall back cleanly if browser only permits 1 recorder
      let handoffHandle: ActiveRecorderHandle | null = null;
      try {
        handoffHandle = this.startHandOffRecorderOnly();
      } catch {
        handoffHandle = null;
      }

      this.rotationTimer = setTimeout(() => {
        void this.finalizeRecorderHandle(currentHandle).then(() => {
          if (handoffHandle) {
            this.activeRecorder = handoffHandle;
            this.scheduleNextRotation(handoffHandle);
          } else if (!this.isPaused && !this.isStopping) {
            this.startSegmentRecording();
          }
        });
      }, overlapLeadMs);
    }, Math.max(1000, intervalMs - overlapLeadMs));
  }

  private startHandOffRecorderOnly(): ActiveRecorderHandle {
    if (!this.destination) {
      throw new Error('Audio destination missing');
    }
    const preferredMime = selectPreferredRecorderMimeType();
    const options: MediaRecorderOptions = preferredMime
      ? { mimeType: preferredMime, audioBitsPerSecond: 128000 }
      : { audioBitsPerSecond: 128000 };

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(this.destination.stream, options);
    } catch {
      recorder = new MediaRecorder(this.destination.stream);
    }

    const segmentIndex = this.nextSegmentIndex++;
    const handle: ActiveRecorderHandle = {
      recorder,
      chunks: [],
      segmentIndex,
      startOffsetSec: this.elapsedSec,
      startedAtMs: Date.now(),
      maxPeak: 0,
      rmsSamples: [],
      mimeType: recorder.mimeType || preferredMime || 'audio/webm'
    };

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        handle.chunks.push(ev.data);
      }
    };
    recorder.start(1000);
    return handle;
  }

  private finalizeRecorderHandle(handle: ActiveRecorderHandle): Promise<void> {
    const meetingRms = readAnalyserLevel(this.displayAnalyser);
    const micRms = this.micMuted ? 0 : readAnalyserLevel(this.micAnalyser);
    const combined = Math.max(meetingRms, micRms);
    if (combined > 0 || handle.rmsSamples.length === 0) {
      handle.rmsSamples.push(combined);
      if (combined > handle.maxPeak) handle.maxPeak = combined;
    }

    return new Promise((resolve) => {
      const rec = handle.recorder;
      if (rec.state === 'inactive') {
        this.emitSegment(handle);
        resolve();
        return;
      }
      rec.onstop = () => {
        this.emitSegment(handle);
        resolve();
      };
      try {
        rec.stop();
      } catch {
        this.emitSegment(handle);
        resolve();
      }
    });
  }

  private emitSegment(handle: ActiveRecorderHandle): void {
    const durationSec = Math.max(1, Math.round((Date.now() - handle.startedAtMs) / 1000));
    const endOffsetSec = handle.startOffsetSec + durationSec;
    const blob = new Blob(handle.chunks, { type: handle.mimeType });
    if (blob.size === 0) return;

    const avgRms =
      handle.rmsSamples.length > 0
        ? handle.rmsSamples.reduce((a, b) => a + b, 0) / handle.rmsSamples.length
        : 0;
    const rmsDb = avgRms > 1e-5 ? Math.round(20 * Math.log10(avgRms) * 10) / 10 : -100;

    const segment: AudioSegmentRecord = {
      id: createId('seg'),
      meetingId: this.meetingId,
      index: handle.segmentIndex,
      startOffsetSec: handle.startOffsetSec,
      endOffsetSec,
      durationSec,
      mimeType: handle.mimeType,
      sizeBytes: blob.size,
      rmsDb,
      peak: Math.round(handle.maxPeak * 1000) / 1000,
      status: 'recorded',
      blob,
      createdAt: new Date().toISOString()
    };

    this.callbacks.onSegmentReady(segment);
  }

  private startMetersAndClock(): void {
    let lastTickMs = Date.now();
    this.meterTimer = setInterval(() => {
      if (this.isPaused || this.isStopping) return;

      const now = Date.now();
      if (now - lastTickMs >= 1000) {
        const deltaSec = Math.floor((now - lastTickMs) / 1000);
        lastTickMs += deltaSec * 1000;
        this.elapsedSec += deltaSec;
        this.callbacks.onTick(this.elapsedSec);
      }

      const meetingRms = readAnalyserLevel(this.displayAnalyser);
      const micRms = this.micMuted ? 0 : readAnalyserLevel(this.micAnalyser);
      const combined = Math.max(meetingRms, micRms);

      if (this.activeRecorder) {
        this.activeRecorder.rmsSamples.push(combined);
        if (combined > this.activeRecorder.maxPeak) {
          this.activeRecorder.maxPeak = combined;
        }
      }

      if (combined < 0.004) {
        this.silenceAccumulatedMs += 200;
      } else {
        this.silenceAccumulatedMs = 0;
      }

      this.callbacks.onDiagnostics({
        hasMeetingAudio: Boolean(this.displayStream && this.displayStream.getAudioTracks().length > 0),
        hasMicAudio: Boolean(this.micStream && this.micStream.getAudioTracks().length > 0),
        meetingLevel: Math.min(1, meetingRms * 5.5),
        micLevel: Math.min(1, micRms * 5.5),
        mixedLevel: Math.min(1, combined * 5.5),
        silenceWarning: this.silenceAccumulatedMs >= 35000,
        micMuted: this.micMuted,
        sourceLabel: this.sourceLabel
      });
    }, 200);
  }

  private startSpeechRecognitionCompanion(): void {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRec) return;

    try {
      const rec = new SpeechRec() as {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: ((ev: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = 'en-US';
      rec.onresult = (ev) => {
        let interimBuffer = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const res = ev.results[i];
          const text = res[0]?.transcript?.trim();
          if (!text) continue;
          if (res.isFinal) {
            this.callbacks.onLiveCaption?.({
              id: createId('cap'),
              timestampSec: this.elapsedSec,
              timestampLabel: formatDuration(this.elapsedSec),
              speaker: 'Live Mic Caption',
              text,
              isInterim: true
            });
          } else {
            interimBuffer = interimBuffer ? `${interimBuffer} ${text}` : text;
          }
        }
        this.callbacks.onInterimCaption?.(interimBuffer);
      };
      rec.onerror = () => {
        // Ignore transient recognition errors so recording never fails
      };
      rec.onend = () => {
        if (!this.isPaused && !this.isStopping) {
          try {
            rec.start();
          } catch {
            // Ignore restart race
          }
        }
      };
      rec.start();
      this.speechRecognition = rec;
    } catch {
      // Optional companion; never fail capture
    }
  }

  setMicMuted(muted: boolean): void {
    this.micMuted = muted;
    if (this.micGain) {
      this.micGain.gain.value = muted ? 0 : 1.0;
    }
  }

  async pause(): Promise<void> {
    if (this.isPaused || this.isStopping) return;
    this.isPaused = true;
    this.clearRotationTimers();
    if (this.activeRecorder) {
      const handle = this.activeRecorder;
      this.activeRecorder = null;
      await this.finalizeRecorderHandle(handle);
    }
    try {
      this.speechRecognition?.stop?.();
    } catch {
      // ignore
    }
  }

  async resume(): Promise<void> {
    if (!this.isPaused || this.isStopping) return;
    this.isPaused = false;
    this.silenceAccumulatedMs = 0;
    if (this.audioCtx?.state === 'suspended') {
      await this.audioCtx.resume();
    }
    this.startSegmentRecording();
  }

  private async handleExternalStreamEnded(): Promise<void> {
    if (this.isStopping) return;
    await this.stop();
    this.callbacks.onExternalStop?.(
      'Screen/Tab audio share ended externally. All recorded segments up to this moment were safely saved.'
    );
  }

  async stop(): Promise<void> {
    if (this.isStopping) return;
    this.isStopping = true;
    this.clearRotationTimers();
    if (this.meterTimer) {
      clearInterval(this.meterTimer);
      this.meterTimer = null;
    }

    try {
      this.speechRecognition?.stop?.();
    } catch {
      // ignore
    }
    this.speechRecognition = null;

    if (this.activeRecorder) {
      const handle = this.activeRecorder;
      this.activeRecorder = null;
      await this.finalizeRecorderHandle(handle);
    }

    this.stopAllStreams();
    if (this.audioCtx) {
      await this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }

  private clearRotationTimers(): void {
    if (this.overlapTimer) {
      clearTimeout(this.overlapTimer);
      this.overlapTimer = null;
    }
    if (this.rotationTimer) {
      clearTimeout(this.rotationTimer);
      this.rotationTimer = null;
    }
  }

  private stopAllStreams(): void {
    for (const stream of [this.displayStream, this.micStream, this.destination?.stream]) {
      if (!stream) continue;
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
    }
    this.displayStream = null;
    this.micStream = null;
    this.destination = null;
  }
}
