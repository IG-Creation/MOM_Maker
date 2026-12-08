/**
 * Normalizes MIME type strings (stripping codec parameters) and picks a valid file extension.
 */
export function normalizeAudioMimeAndExtension(rawMimeType?: string): {
  mimeType: string;
  extension: string;
} {
  const clean = (rawMimeType || 'audio/webm').split(';')[0].trim().toLowerCase();

  switch (clean) {
    case 'audio/wav':
    case 'audio/wave':
    case 'audio/x-wav':
      return { mimeType: 'audio/wav', extension: 'wav' };
    case 'audio/mp4':
    case 'audio/m4a':
    case 'audio/x-m4a':
    case 'video/mp4':
      return { mimeType: 'audio/mp4', extension: 'm4a' };
    case 'audio/mpeg':
    case 'audio/mp3':
      return { mimeType: 'audio/mpeg', extension: 'mp3' };
    case 'audio/ogg':
    case 'audio/opus':
    case 'video/ogg':
      return { mimeType: 'audio/ogg', extension: 'ogg' };
    case 'audio/flac':
      return { mimeType: 'audio/flac', extension: 'flac' };
    case 'audio/aac':
      return { mimeType: 'audio/aac', extension: 'aac' };
    case 'video/webm':
    case 'audio/webm':
    default:
      return { mimeType: 'audio/webm', extension: 'webm' };
  }
}

export function selectPreferredRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') {
    return 'audio/webm';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/ogg;codecs=opus'
  ];
  for (const candidate of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return '';
}

/**
 * Safely encodes a Blob to base64 without overflowing the call stack on large files.
 */
export async function blobToBase64(blob: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const commaIndex = result.indexOf(',');
        resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read audio blob'));
      reader.readAsDataURL(blob);
    });
  }

  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Computes RMS dBFS and peak amplitude from time-domain PCM samples [-1, 1].
 */
export function computeAudioMetrics(samples: Float32Array): {
  rms: number;
  rmsDb: number;
  peak: number;
} {
  if (samples.length === 0) {
    return { rms: 0, rmsDb: -100, peak: 0 };
  }
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
    sumSq += samples[i] * samples[i];
  }
  const rms = Math.sqrt(sumSq / samples.length);
  const rmsDb = rms > 1e-5 ? 20 * Math.log10(rms) : -100;
  return { rms, rmsDb, peak };
}

/**
 * Encodes mono Float32 PCM samples into a standalone 16-bit RIFF WAV Blob.
 */
export function encodeMonoWavBlob(samples: Float32Array, sampleRate = 16000): Blob {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Downmixes multi-channel PCM data and resamples linearly to a target rate (default 16kHz).
 */
export function downmixAndResample(
  channels: Float32Array[],
  sourceSampleRate: number,
  targetSampleRate = 16000
): Float32Array {
  if (channels.length === 0 || channels[0].length === 0) {
    return new Float32Array(0);
  }
  const length = channels[0].length;
  const mono = new Float32Array(length);
  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    for (let i = 0; i < length; i++) {
      mono[i] += ch[i] / channels.length;
    }
  }

  if (sourceSampleRate === targetSampleRate) {
    return mono;
  }

  const ratio = sourceSampleRate / targetSampleRate;
  const outputLength = Math.max(1, Math.floor(mono.length / ratio));
  const resampled = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const srcIdx = i * ratio;
    const low = Math.floor(srcIdx);
    const high = Math.min(mono.length - 1, low + 1);
    const frac = srcIdx - low;
    resampled[i] = mono[low] * (1 - frac) + mono[high] * frac;
  }
  return resampled;
}

export interface SlicedAudioChunk {
  index: number;
  startOffsetSec: number;
  endOffsetSec: number;
  durationSec: number;
  rmsDb: number;
  peak: number;
  blob: Blob;
}

/**
 * Splits mono PCM samples into bounded WAV segments with exact timestamp offsets.
 * Keeps every chunk well below API upload limits even for multi-hour recordings.
 */
export function sliceMonoPcmToWavChunks(
  monoSamples: Float32Array,
  sampleRate = 16000,
  chunkDurationSec = 180
): SlicedAudioChunk[] {
  if (monoSamples.length === 0) {
    return [];
  }
  const safeChunkSec = Math.max(10, chunkDurationSec);
  const samplesPerChunk = Math.floor(safeChunkSec * sampleRate);
  const chunks: SlicedAudioChunk[] = [];

  let offset = 0;
  let index = 0;
  while (offset < monoSamples.length) {
    const end = Math.min(monoSamples.length, offset + samplesPerChunk);
    const slice = monoSamples.subarray(offset, end);
    const startOffsetSec = offset / sampleRate;
    const endOffsetSec = end / sampleRate;
    const metrics = computeAudioMetrics(slice);
    chunks.push({
      index,
      startOffsetSec: Math.round(startOffsetSec * 100) / 100,
      endOffsetSec: Math.round(endOffsetSec * 100) / 100,
      durationSec: Math.round((endOffsetSec - startOffsetSec) * 100) / 100,
      rmsDb: Math.round(metrics.rmsDb * 10) / 10,
      peak: Math.round(metrics.peak * 1000) / 1000,
      blob: encodeMonoWavBlob(slice, sampleRate)
    });
    offset = end;
    index++;
  }

  return chunks;
}

export async function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return await blob.arrayBuffer();
  }
  return await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read audio blob'));
    reader.readAsArrayBuffer(blob);
  });
}

function tryParsePcmWav(buffer: ArrayBuffer): { channels: Float32Array[]; sampleRate: number } | null {
  if (buffer.byteLength < 44) return null;
  const view = new DataView(buffer);
  const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  const wave = String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11));
  if (riff !== 'RIFF' || wave !== 'WAVE') return null;

  let offset = 12;
  let numChannels = 1;
  let sampleRate = 16000;
  let bitsPerSample = 16;
  let audioFormat = 1;

  while (offset + 8 <= buffer.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3)
    );
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ' && offset + 24 <= buffer.byteLength) {
      audioFormat = view.getUint16(offset + 8, true);
      numChannels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bitsPerSample = view.getUint16(offset + 22, true);
    } else if (id === 'data' && audioFormat === 1 && bitsPerSample === 16) {
      const dataStart = offset + 8;
      const dataEnd = Math.min(buffer.byteLength, dataStart + size);
      const totalSamples = Math.floor((dataEnd - dataStart) / (2 * numChannels));
      const channels = Array.from({ length: numChannels }, () => new Float32Array(totalSamples));
      let pos = dataStart;
      for (let i = 0; i < totalSamples; i++) {
        for (let c = 0; c < numChannels; c++) {
          channels[c][i] = view.getInt16(pos, true) / 0x8000;
          pos += 2;
        }
      }
      return { channels, sampleRate };
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

/**
 * Decodes any browser-supported audio Blob (WebM/Opus, MP4, MP3, WAV, OGG) into 16kHz mono Float32 PCM.
 */
export async function decodeAudioBlobToMono16k(blob: Blob): Promise<Float32Array> {
  const buffer = await readBlobAsArrayBuffer(blob);
  const parsedWav = tryParsePcmWav(buffer);
  if (parsedWav) {
    return downmixAndResample(parsedWav.channels, parsedWav.sampleRate, 16000);
  }

  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!AudioCtx) {
    throw new Error('Web Audio API is unavailable to decode this audio segment.');
  }

  const ctx = new AudioCtx();
  try {
    const audioBuffer = await ctx.decodeAudioData(buffer.slice(0));
    const channels: Float32Array[] = [];
    for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
      channels.push(audioBuffer.getChannelData(c));
    }
    return downmixAndResample(channels, audioBuffer.sampleRate, 16000);
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * Decodes an uploaded audio/video File into 16kHz mono WAV chunks.
 * Falls back to passing small browser-unsupported audio files directly if <= 20MB.
 */
export async function splitUploadedMediaFile(
  file: File,
  chunkDurationSec = 180
): Promise<SlicedAudioChunk[]> {
  const maxDirectSize = 18 * 1024 * 1024;
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;

  if (!AudioCtx) {
    if (file.size <= maxDirectSize) {
      const { mimeType } = normalizeAudioMimeAndExtension(file.type);
      return [
        {
          index: 0,
          startOffsetSec: 0,
          endOffsetSec: chunkDurationSec,
          durationSec: chunkDurationSec,
          rmsDb: -20,
          peak: 0.5,
          blob: new Blob([await readBlobAsArrayBuffer(file)], { type: mimeType })
        }
      ];
    }
    throw new Error('Web Audio API is unavailable in this environment to split large media files.');
  }

  const ctx = new AudioCtx();
  try {
    const arrayBuffer = await readBlobAsArrayBuffer(file);
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const channels: Float32Array[] = [];
    for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
      channels.push(audioBuffer.getChannelData(c));
    }
    const mono16k = downmixAndResample(channels, audioBuffer.sampleRate, 16000);
    return sliceMonoPcmToWavChunks(mono16k, 16000, chunkDurationSec);
  } catch (err) {
    if (file.size <= maxDirectSize) {
      const { mimeType } = normalizeAudioMimeAndExtension(file.type);
      return [
        {
          index: 0,
          startOffsetSec: 0,
          endOffsetSec: chunkDurationSec,
          durationSec: chunkDurationSec,
          rmsDb: -20,
          peak: 0.5,
          blob: new Blob([await readBlobAsArrayBuffer(file)], { type: mimeType })
        }
      ];
    }
    throw new Error(
      `Could not decode "${file.name}" (${(file.size / (1024 * 1024)).toFixed(1)} MB) in browser: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  } finally {
    await ctx.close().catch(() => {});
  }
}
