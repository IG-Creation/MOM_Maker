import { describe, expect, it } from 'vitest';
import {
  blobToBase64,
  computeAudioMetrics,
  downmixAndResample,
  encodeMonoWavBlob,
  normalizeAudioMimeAndExtension,
  sliceMonoPcmToWavChunks
} from '../utils/audio';

describe('audio utilities', () => {
  it('normalizes MIME types and codec parameters cleanly', () => {
    expect(normalizeAudioMimeAndExtension('audio/webm;codecs=opus')).toEqual({
      mimeType: 'audio/webm',
      extension: 'webm'
    });
    expect(normalizeAudioMimeAndExtension('audio/mp4;codecs=mp4a.40.2')).toEqual({
      mimeType: 'audio/mp4',
      extension: 'm4a'
    });
    expect(normalizeAudioMimeAndExtension('audio/wav')).toEqual({
      mimeType: 'audio/wav',
      extension: 'wav'
    });
    expect(normalizeAudioMimeAndExtension('')).toEqual({
      mimeType: 'audio/webm',
      extension: 'webm'
    });
  });

  it('encodes valid RIFF/WAVE PCM header and clamps out-of-range samples', async () => {
    const samples = new Float32Array([0, 0.5, -0.5, 2.5, -2.5]);
    const wav = encodeMonoWavBlob(samples, 16000);
    expect(wav.type).toBe('audio/wav');
    expect(wav.size).toBe(44 + samples.length * 2);

    const buf = await wav.arrayBuffer();
    const view = new DataView(buf);
    const riff = String.fromCharCode(
      view.getUint8(0),
      view.getUint8(1),
      view.getUint8(2),
      view.getUint8(3)
    );
    const wave = String.fromCharCode(
      view.getUint8(8),
      view.getUint8(9),
      view.getUint8(10),
      view.getUint8(11)
    );
    expect(riff).toBe('RIFF');
    expect(wave).toBe('WAVE');
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getInt16(44 + 3 * 2, true)).toBe(0x7fff);
    expect(view.getInt16(44 + 4 * 2, true)).toBe(-0x8000);
  });

  it('downmixes stereo and resamples to 16kHz mono', () => {
    const left = new Float32Array(48000).fill(0.4);
    const right = new Float32Array(48000).fill(0.2);
    const out = downmixAndResample([left, right], 48000, 16000);
    expect(out.length).toBe(16000);
    expect(out[0]).toBeCloseTo(0.3, 4);
  });

  it('slices multi-segment PCM buffers with accurate offsets', () => {
    // 35 seconds at 16kHz -> with 15s chunk duration -> 3 chunks (15s, 15s, 5s)
    const sampleRate = 16000;
    const pcm = new Float32Array(sampleRate * 35).fill(0.1);
    const chunks = sliceMonoPcmToWavChunks(pcm, sampleRate, 15);
    expect(chunks).toHaveLength(3);
    expect(chunks[0].startOffsetSec).toBe(0);
    expect(chunks[0].endOffsetSec).toBe(15);
    expect(chunks[1].startOffsetSec).toBe(15);
    expect(chunks[1].endOffsetSec).toBe(30);
    expect(chunks[2].startOffsetSec).toBe(30);
    expect(chunks[2].endOffsetSec).toBe(35);
    expect(chunks[2].durationSec).toBe(5);
  });

  it('computes RMS dBFS and peak metrics accurately', () => {
    const silence = new Float32Array(1024);
    expect(computeAudioMetrics(silence).rmsDb).toBe(-100);
    expect(computeAudioMetrics(silence).peak).toBe(0);

    const tone = new Float32Array(1024).fill(0.5);
    const metrics = computeAudioMetrics(tone);
    expect(metrics.peak).toBe(0.5);
    expect(metrics.rmsDb).toBeCloseTo(-6.02, 1);
  });

  it('converts large blobs to base64 without call stack overflow', async () => {
    const largeBytes = new Uint8Array(250_000).fill(65);
    const blob = new Blob([largeBytes], { type: 'audio/wav' });
    const b64 = await blobToBase64(blob);
    expect(b64.length).toBeGreaterThan(300_000);
  });
});
