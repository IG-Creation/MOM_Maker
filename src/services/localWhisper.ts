import type { AudioSegmentRecord, TranscriptLine } from '../types/mom';
import type * as TransformersModule from '@huggingface/transformers';
import { decodeAudioBlobToMono16k } from '../utils/audio';
import { createId, formatDuration } from '../utils/time';

const TRANSFORMERS_CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/+esm',
  'https://esm.sh/@huggingface/transformers@4.3.2'
];

async function loadTransformersRuntime(): Promise<typeof TransformersModule> {
  let lastError: unknown;
  for (const cdnUrl of TRANSFORMERS_CDN_URLS) {
    try {
      return (await import(/* @vite-ignore */ cdnUrl)) as typeof TransformersModule;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(
    `Could not load Local Whisper runtime from CDN: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

export interface WhisperProgressEvent {
  status: string;
  file?: string;
  progress?: number;
}

export type LocalWhisperPipelineFn = (
  audio: Float32Array,
  options?: {
    chunk_length_s?: number;
    stride_length_s?: number;
    return_timestamps?: boolean;
    language?: string;
    task?: 'transcribe' | 'translate';
  }
) => Promise<{
  text?: string;
  chunks?: Array<{ timestamp?: [number | null, number | null]; text?: string }>;
}>;

export type LocalWhisperLoader = (
  modelId: string,
  onProgress?: (event: WhisperProgressEvent) => void
) => Promise<LocalWhisperPipelineFn>;

const loadedPipelines = new Map<string, LocalWhisperPipelineFn>();
const loadingPipelines = new Map<string, Promise<LocalWhisperPipelineFn>>();

let customLoaderOverride: LocalWhisperLoader | null = null;

export function __setLocalWhisperLoaderForTest(loader: LocalWhisperLoader | null): void {
  customLoaderOverride = loader;
  loadedPipelines.clear();
  loadingPipelines.clear();
}

export const LOCAL_WHISPER_MODELS = [
  {
    id: 'Xenova/whisper-base.en',
    label: 'Whisper Base English (~75 MB, High Accuracy — Recommended)'
  },
  {
    id: 'Xenova/whisper-tiny.en',
    label: 'Whisper Tiny English (~40 MB, Fastest)'
  },
  {
    id: 'Xenova/whisper-base',
    label: 'Whisper Base Multilingual (~75 MB, 99 Languages)'
  },
  {
    id: 'Xenova/whisper-small.en',
    label: 'Whisper Small English (~240 MB, Ultra Accuracy)'
  }
];

async function getWhisperPipeline(
  modelId: string,
  onProgress?: (event: WhisperProgressEvent) => void
): Promise<LocalWhisperPipelineFn> {
  const existing = loadedPipelines.get(modelId);
  if (existing) return existing;

  const inflight = loadingPipelines.get(modelId);
  if (inflight) return inflight;

  const loadPromise = (async () => {
    if (customLoaderOverride) {
      const fn = await customLoaderOverride(modelId, onProgress);
      loadedPipelines.set(modelId, fn);
      return fn;
    }

    const transformers = await loadTransformersRuntime();
    if (transformers.env) {
      transformers.env.allowLocalModels = false;
      const wasmEnv = transformers.env.backends?.onnx?.wasm;
      if (wasmEnv && typeof window !== 'undefined' && !window.crossOriginIsolated) {
        wasmEnv.numThreads = 1;
      }
    }

    const asr = await transformers.pipeline('automatic-speech-recognition', modelId, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: (ev: unknown) => {
        if (ev && typeof ev === 'object') {
          const obj = ev as { status?: string; file?: string; progress?: number };
          onProgress?.({
            status: obj.status || 'loading',
            file: obj.file,
            progress: typeof obj.progress === 'number' ? Math.round(obj.progress) : undefined
          });
        }
      }
    });

    const fn: LocalWhisperPipelineFn = async (audio, options) => {
      const out = await asr(audio, options);
      return out as {
        text?: string;
        chunks?: Array<{ timestamp?: [number | null, number | null]; text?: string }>;
      };
    };

    loadedPipelines.set(modelId, fn);
    return fn;
  })();

  loadingPipelines.set(modelId, loadPromise);
  try {
    return await loadPromise;
  } finally {
    loadingPipelines.delete(modelId);
  }
}

export async function transcribeWithLocalWhisper(
  segment: AudioSegmentRecord,
  options: {
    modelId?: string;
    language?: string;
    onModelProgress?: (event: WhisperProgressEvent) => void;
  } = {}
): Promise<{ lines: TranscriptLine[]; transcriptText: string }> {
  const modelId = options.modelId?.trim() || 'Xenova/whisper-base.en';
  const pcm16k = await decodeAudioBlobToMono16k(segment.blob);

  if (pcm16k.length === 0) {
    return { lines: [], transcriptText: '' };
  }

  const transcriber = await getWhisperPipeline(modelId, options.onModelProgress);
  const isEnglishOnly = modelId.endsWith('.en');
  const langOpt =
    !isEnglishOnly && options.language && options.language !== 'auto'
      ? { language: options.language, task: 'transcribe' as const }
      : {};

  const output = await transcriber(pcm16k, {
    chunk_length_s: 28,
    stride_length_s: 5,
    return_timestamps: true,
    ...langOpt
  });

  const lines: TranscriptLine[] = [];
  if (Array.isArray(output.chunks) && output.chunks.length > 0) {
    for (const chunk of output.chunks) {
      const txt = (chunk.text ?? '').trim();
      if (!txt) continue;
      const startRel = typeof chunk.timestamp?.[0] === 'number' ? chunk.timestamp[0] : 0;
      const absSec = Math.max(0, Math.round(segment.startOffsetSec + startRel));
      lines.push({
        id: createId('line'),
        timestampSec: absSec,
        timestampLabel: formatDuration(absSec),
        speaker: 'Meeting Audio',
        text: txt,
        segmentIndex: segment.index
      });
    }
  } else if (output.text?.trim()) {
    const absSec = Math.max(0, Math.round(segment.startOffsetSec));
    lines.push({
      id: createId('line'),
      timestampSec: absSec,
      timestampLabel: formatDuration(absSec),
      speaker: 'Meeting Audio',
      text: output.text.trim(),
      segmentIndex: segment.index
    });
  }

  return {
    lines,
    transcriptText: lines.map((l) => `[${l.timestampLabel}] ${l.speaker}: ${l.text}`).join('\n')
  };
}
