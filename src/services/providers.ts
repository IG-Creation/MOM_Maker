import type {
  AudioSegmentRecord,
  ProviderId,
  ProviderSettings,
  TranscriptLine
} from '../types/mom';
import { blobToBase64, normalizeAudioMimeAndExtension } from '../utils/audio';
import { ProviderHttpError, withRetry } from '../utils/retry';
import { createId, formatDuration, parseTimestampToSeconds } from '../utils/time';
import {
  transcribeWithLocalWhisper,
  type WhisperProgressEvent
} from './localWhisper';

// Strictly boilerplate non-speech artifacts only — never delete single real words like "you" or "yes"
const WHISPER_BOILERPLATE_PATTERNS = [
  /^thank you for watching[.!]?$/i,
  /^thanks for watching[.!]?$/i,
  /^please subscribe[.!]?$/i,
  /^subtitles by\s+/i,
  /^amara\.org/i,
  /^mbc 뉴스/i,
  /^\[?blank_audio\]?$/i,
  /^\[?silence\]?$/i,
  /^\.+$/
];

export function isLikelyWhisperHallucination(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return WHISPER_BOILERPLATE_PATTERNS.some((re) => re.test(trimmed));
}

export function resolveEffectiveProviders(settings: ProviderSettings): {
  sttProvider: ProviderId;
  llmProvider: ProviderId;
} {
  if (settings.useSeparateProviders) {
    return {
      sttProvider: settings.sttProvider,
      llmProvider:
        settings.llmProvider === 'local-whisper' ? 'offline' : settings.llmProvider
    };
  }
  if (settings.primaryProvider === 'local-whisper') {
    return {
      sttProvider: 'local-whisper',
      llmProvider: 'offline'
    };
  }
  return {
    sttProvider: settings.primaryProvider,
    llmProvider: settings.primaryProvider
  };
}

export function getProviderCredentials(
  settings: ProviderSettings,
  provider: ProviderId
): {
  apiKey: string;
  baseUrl: string;
  llmModel: string;
  sttModel: string;
} {
  switch (provider) {
    case 'local-whisper':
      return {
        apiKey: '',
        baseUrl: '',
        llmModel: 'offline-heuristic',
        sttModel: settings.localWhisperModel?.trim() || 'Xenova/whisper-base.en'
      };
    case 'gemini':
      return {
        apiKey: settings.geminiApiKey.trim(),
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        llmModel: settings.geminiModel.trim() || 'gemini-2.5-flash',
        sttModel: settings.geminiSttModel.trim() || 'gemini-2.5-flash'
      };
    case 'openai':
      return {
        apiKey: settings.openaiApiKey.trim(),
        baseUrl: 'https://api.openai.com/v1',
        llmModel: settings.openaiModel.trim() || 'gpt-4o-mini',
        sttModel: settings.openaiSttModel.trim() || 'whisper-1'
      };
    case 'groq':
      return {
        apiKey: settings.groqApiKey.trim(),
        baseUrl: 'https://api.groq.com/openai/v1',
        llmModel: settings.groqModel.trim() || 'llama-3.3-70b-versatile',
        sttModel: settings.groqSttModel.trim() || 'whisper-large-v3-turbo'
      };
    case 'custom': {
      const cleanedBase = (settings.customBaseUrl.trim() || 'http://localhost:11434/v1').replace(
        /\/+$/,
        ''
      );
      return {
        apiKey: settings.customApiKey.trim(),
        baseUrl: cleanedBase,
        llmModel: settings.customModel.trim() || 'llama3.1',
        sttModel: settings.customSttModel.trim() || 'whisper-1'
      };
    }
    case 'offline':
    default:
      return {
        apiKey: '',
        baseUrl: '',
        llmModel: 'offline-heuristic',
        sttModel: 'offline-browser'
      };
  }
}

export function hasRequiredApiKey(settings: ProviderSettings, provider: ProviderId): boolean {
  if (provider === 'offline' || provider === 'local-whisper') {
    return true;
  }
  if (provider === 'custom') {
    return Boolean(settings.customBaseUrl.trim());
  }
  const { apiKey } = getProviderCredentials(settings, provider);
  return Boolean(apiKey);
}

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return `HTTP ${response.status} ${response.statusText}`;
    try {
      const parsed = JSON.parse(text) as {
        error?: { message?: string } | string;
        message?: string;
      };
      if (typeof parsed.error === 'string') return parsed.error;
      if (parsed.error && typeof parsed.error.message === 'string') return parsed.error.message;
      if (typeof parsed.message === 'string') return parsed.message;
    } catch {
      // plain text fallback
    }
    return text.slice(0, 300);
  } catch {
    return `HTTP ${response.status} ${response.statusText}`;
  }
}

async function fetchWithCheckedStatus(
  url: string,
  init: RequestInit,
  providerLabel: string
): Promise<Response> {
  const response = await fetch(url, init);
  if (response.ok) return response;

  const detail = await parseErrorMessage(response);
  const status = response.status;

  if (status === 401 || status === 403) {
    throw new ProviderHttpError(
      `${providerLabel} authentication failed (${status}): ${detail}. Please verify your API key in Settings.`,
      status,
      false
    );
  }

  if (status === 429) {
    throw new ProviderHttpError(
      `${providerLabel} rate limit reached (429): ${detail}`,
      status,
      true
    );
  }

  if (status >= 500) {
    throw new ProviderHttpError(
      `${providerLabel} server error (${status}): ${detail}`,
      status,
      true
    );
  }

  throw new ProviderHttpError(`${providerLabel} error (${status}): ${detail}`, status, false);
}

function isLikelySpeakerPrefix(candidate: string, hadTimestamp: boolean): boolean {
  const clean = candidate.replace(/\*\*/g, '').trim();
  if (!clean || /^\d+$/.test(clean) || clean.length > 35) return false;
  if (hadTimestamp) return true;
  if (/^(speaker(\s*\d+)?|you|host|participant|meeting audio|live mic caption)$/i.test(clean)) {
    return true;
  }
  const words = clean.split(/\s+/);
  if (words.length > 3) return false;
  // Require capitalized speaker name(s) and exclude common prose prefixes
  const nonSpeakerPrefixes = new Set(['note', 'ratio', 'update', 'warning', 'step', 'tip', 'example']);
  if (nonSpeakerPrefixes.has(clean.toLowerCase())) return false;
  return words.every((w) => /^[A-Z][A-Za-z0-9._-]*$/.test(w));
}

/**
 * Parses Gemini timestamped transcription output and offsets timestamps by segment start time.
 */
export function parseTranscriptTextWithOffset(
  rawText: string,
  segmentStartOffsetSec: number,
  segmentIndex: number
): TranscriptLine[] {
  const cleaned = rawText.trim();
  if (!cleaned || /^\[?SILENCE\]?$/i.test(cleaned)) {
    return [];
  }

  const lines: TranscriptLine[] = [];
  const rawLines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let lastRelSec = 0;

  for (const rawLine of rawLines) {
    if (/^\[?SILENCE\]?$/i.test(rawLine)) continue;

    // Strip leading bullet markers or bold formatting around timestamps/speakers
    const line = rawLine.replace(/^[-*•]\s+/, '').trim();
    const tsMatch = line.match(/^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*[-–—]?\s*(.+)$/);

    let hadTimestamp = false;
    let relativeSec = lastRelSec;
    let body = line;

    if (tsMatch) {
      hadTimestamp = true;
      relativeSec = parseTimestampToSeconds(tsMatch[1]);
      lastRelSec = relativeSec;
      body = tsMatch[2].trim();
    }

    let speaker = 'Speaker';
    let text = body;
    const spMatch = body.match(/^\*{0,2}([A-Za-z][A-Za-z0-9 ._-]{0,34})\*{0,2}:\s+(.+)$/);
    if (spMatch && isLikelySpeakerPrefix(spMatch[1], hadTimestamp)) {
      speaker = spMatch[1].replace(/\*\*/g, '').trim();
      text = spMatch[2].trim();
    }

    if (!text || isLikelyWhisperHallucination(text)) continue;

    const absSec = Math.max(0, Math.round(segmentStartOffsetSec + relativeSec));
    lines.push({
      id: createId('line'),
      timestampSec: absSec,
      timestampLabel: formatDuration(absSec),
      speaker,
      text,
      segmentIndex
    });
  }

  return lines;
}

/**
 * Merges transcript lines from overlapping consecutive audio segments,
 * deduplicating only boundary echoes within ±4s across different segmentIndex values.
 */
export function mergeTranscriptLinesWithOverlap(lines: TranscriptLine[]): TranscriptLine[] {
  const sorted = [...lines].sort((a, b) => {
    if (a.timestampSec !== b.timestampSec) return a.timestampSec - b.timestampSec;
    return (a.segmentIndex ?? 0) - (b.segmentIndex ?? 0);
  });

  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  const result: TranscriptLine[] = [];
  for (const current of sorted) {
    const currNorm = normalize(current.text);
    if (!currNorm) continue;

    const duplicateIdx = result.findIndex((prev) => {
      if (
        prev.segmentIndex === undefined ||
        current.segmentIndex === undefined ||
        prev.segmentIndex === current.segmentIndex
      ) {
        return false;
      }
      if (Math.abs(prev.timestampSec - current.timestampSec) > 4) {
        return false;
      }
      const prevNorm = normalize(prev.text);
      if (!prevNorm) return false;
      return (
        prevNorm === currNorm ||
        (currNorm.length > 12 && prevNorm.includes(currNorm)) ||
        (prevNorm.length > 12 && currNorm.includes(prevNorm))
      );
    });

    if (duplicateIdx >= 0) {
      // Keep the longer/more complete version at the overlap boundary
      if (current.text.length > result[duplicateIdx].text.length) {
        result[duplicateIdx] = current;
      }
    } else {
      result.push(current);
    }
  }

  return result;
}

export async function transcribeAudioSegment(
  segment: AudioSegmentRecord,
  settings: ProviderSettings,
  options: {
    previousTailText?: string;
    attendeesHint?: string;
    signal?: AbortSignal;
    onRetry?: (attempt: number, delayMs: number, error: Error) => void;
    onLocalModelProgress?: (event: WhisperProgressEvent) => void;
  } = {}
): Promise<{ lines: TranscriptLine[]; transcriptText: string; provider: ProviderId }> {
  const { sttProvider } = resolveEffectiveProviders(settings);

  if (sttProvider === 'offline') {
    throw new Error(
      'Offline Text-Only mode skips audio transcription. Switch to Local In-Browser Whisper (Free) or a Cloud STT provider in AI Settings.'
    );
  }

  if (sttProvider === 'local-whisper') {
    const res = await transcribeWithLocalWhisper(segment, {
      modelId: settings.localWhisperModel,
      language: settings.language,
      onModelProgress: options.onLocalModelProgress
    });
    return {
      ...res,
      provider: 'local-whisper'
    };
  }

  if (!hasRequiredApiKey(settings, sttProvider)) {
    throw new Error(
      `Missing API key for ${sttProvider.toUpperCase()}. Open Settings to add your key or select Local In-Browser Whisper (Free).`
    );
  }

  const creds = getProviderCredentials(settings, sttProvider);
  const { mimeType, extension } = normalizeAudioMimeAndExtension(segment.mimeType || segment.blob.type);

  if (sttProvider === 'gemini') {
    const base64Audio = await blobToBase64(segment.blob);
    const attendeesClause = options.attendeesHint?.trim()
      ? `Likely attendees/speakers: ${options.attendeesHint.trim()}. `
      : '';
    const langClause =
      settings.language && settings.language !== 'auto'
        ? `Primary language: ${settings.language}. `
        : '';
    const contextClause = options.previousTailText?.trim()
      ? `Previous segment ended with: "${options.previousTailText.trim().slice(-240)}". Continue smoothly without omitting overlap context if needed. `
      : '';

    const prompt = [
      'You are a court-grade verbatim meeting transcriber.',
      'Listen carefully and transcribe EVERY SINGLE SPOKEN WORD from start to finish — including single-word replies ("yes", "no", "okay", "wait", "you"), numbers, prices, dates, technical terms, interruptions, and soft background voices.',
      'CRITICAL RULE: NEVER summarize, condense, skip, or paraphrase any spoken word or sentence.',
      attendeesClause,
      langClause,
      contextClause,
      'Format each turn on its own line as: [MM:SS] Speaker: exact verbatim spoken words.',
      'Use relative timestamps starting from [00:00] for this audio clip.',
      'Only reply SILENCE if there is zero audible speech anywhere in the entire clip; otherwise transcribe even faint speech.'
    ]
      .filter(Boolean)
      .join(' ');

    const rawText = await withRetry(
      async () => {
        const res = await fetchWithCheckedStatus(
          `${creds.baseUrl}/models/${encodeURIComponent(creds.sttModel)}:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': creds.apiKey
            },
            signal: options.signal,
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    { text: prompt },
                    {
                      inline_data: {
                        mime_type: mimeType,
                        data: base64Audio
                      }
                    }
                  ]
                }
              ],
              generationConfig: {
                temperature: 0.0,
                maxOutputTokens: 8192
              }
            })
          },
          'Gemini STT'
        );

        const data = (await res.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string }> };
            finishReason?: string;
          }>;
        };

        return (
          data.candidates?.[0]?.content?.parts
            ?.map((p) => p.text ?? '')
            .join('\n')
            .trim() ?? ''
        );
      },
      {
        maxAttempts: 3,
        signal: options.signal,
        onRetry: options.onRetry
      }
    );

    const lines = parseTranscriptTextWithOffset(rawText, segment.startOffsetSec, segment.index);
    return {
      lines,
      transcriptText: lines.map((l) => `[${l.timestampLabel}] ${l.speaker}: ${l.text}`).join('\n'),
      provider: sttProvider
    };
  }

  // OpenAI, Groq, or Custom OpenAI-compatible Whisper transcription
  const endpoint = `${creds.baseUrl}/audio/transcriptions`;
  const headers: Record<string, string> = {};
  if (creds.apiKey) {
    headers.Authorization = `Bearer ${creds.apiKey}`;
  }
  const supportsVerboseJson = !/^gpt-4o/i.test(creds.sttModel);

  const parsedLines = await withRetry(
    async () => {
      const formData = new FormData();
      const fileBlob = new Blob([segment.blob], { type: mimeType });
      formData.append('file', fileBlob, `segment_${segment.index}.${extension}`);
      formData.append('model', creds.sttModel);
      formData.append('temperature', '0');
      formData.append('response_format', supportsVerboseJson ? 'verbose_json' : 'json');
      if (settings.language && settings.language !== 'auto') {
        formData.append('language', settings.language);
      }

      const promptParts: string[] = [];
      if (options.attendeesHint?.trim()) {
        promptParts.push(`Speakers: ${options.attendeesHint.trim()}`);
      }
      if (options.previousTailText?.trim()) {
        promptParts.push(options.previousTailText.trim().slice(-180));
      }
      if (promptParts.length > 0) {
        formData.append('prompt', promptParts.join('. ').slice(0, 224));
      }

      const res = await fetchWithCheckedStatus(
        endpoint,
        {
          method: 'POST',
          headers,
          signal: options.signal,
          body: formData
        },
        `${sttProvider.toUpperCase()} STT`
      );

      const data = (await res.json()) as {
        text?: string;
        segments?: Array<{ start?: number; end?: number; text?: string }>;
      };

      const lines: TranscriptLine[] = [];
      if (Array.isArray(data.segments) && data.segments.length > 0) {
        for (const seg of data.segments) {
          const txt = (seg.text ?? '').trim();
          if (!txt || isLikelyWhisperHallucination(txt)) continue;
          const absSec = Math.max(0, Math.round(segment.startOffsetSec + (seg.start ?? 0)));
          lines.push({
            id: createId('line'),
            timestampSec: absSec,
            timestampLabel: formatDuration(absSec),
            speaker: 'Speaker',
            text: txt,
            segmentIndex: segment.index
          });
        }
      } else if (data.text?.trim()) {
        const txt = data.text.trim();
        if (!isLikelyWhisperHallucination(txt)) {
          const absSec = Math.max(0, Math.round(segment.startOffsetSec));
          lines.push({
            id: createId('line'),
            timestampSec: absSec,
            timestampLabel: formatDuration(absSec),
            speaker: 'Speaker',
            text: txt,
            segmentIndex: segment.index
          });
        }
      }

      return lines;
    },
    {
      maxAttempts: 3,
      signal: options.signal,
      onRetry: options.onRetry
    }
  );

  return {
    lines: parsedLines,
    transcriptText: parsedLines
      .map((l) => `[${l.timestampLabel}] ${l.speaker}: ${l.text}`)
      .join('\n'),
    provider: sttProvider
  };
}

export async function generateLlmCompletion(
  systemPrompt: string,
  userPrompt: string,
  settings: ProviderSettings,
  options: {
    jsonMode?: boolean;
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
    onRetry?: (attempt: number, delayMs: number, error: Error) => void;
  } = {}
): Promise<{ text: string; provider: ProviderId; model: string }> {
  const { llmProvider } = resolveEffectiveProviders(settings);
  if (llmProvider === 'offline' || llmProvider === 'local-whisper') {
    throw new Error('Offline provider selected; use local heuristic synthesizer.');
  }

  if (!hasRequiredApiKey(settings, llmProvider)) {
    throw new Error(
      `Missing API key for ${llmProvider.toUpperCase()}. Configure your API key in Settings or switch to Local / Offline Mode.`
    );
  }

  const creds = getProviderCredentials(settings, llmProvider);
  const temperature = options.temperature ?? 0.2;
  const maxTokens = options.maxTokens ?? 8192;

  if (llmProvider === 'gemini') {
    const text = await withRetry(
      async () => {
        const generationConfig: Record<string, unknown> = {
          temperature,
          maxOutputTokens: maxTokens
        };
        if (options.jsonMode) {
          generationConfig.responseMimeType = 'application/json';
        }

        const res = await fetchWithCheckedStatus(
          `${creds.baseUrl}/models/${encodeURIComponent(creds.llmModel)}:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': creds.apiKey
            },
            signal: options.signal,
            body: JSON.stringify({
              systemInstruction: {
                parts: [{ text: systemPrompt }]
              },
              contents: [
                {
                  role: 'user',
                  parts: [{ text: userPrompt }]
                }
              ],
              generationConfig
            })
          },
          'Gemini'
        );

        const data = (await res.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string }> };
            finishReason?: string;
          }>;
        };

        const output =
          data.candidates?.[0]?.content?.parts
            ?.map((p) => p.text ?? '')
            .join('\n')
            .trim() ?? '';
        if (!output) {
          throw new Error('Gemini returned an empty completion.');
        }
        return output;
      },
      {
        maxAttempts: 3,
        signal: options.signal,
        onRetry: options.onRetry
      }
    );

    return { text, provider: llmProvider, model: creds.llmModel };
  }

  // OpenAI, Groq, or Custom OpenAI-compatible
  const endpoint = `${creds.baseUrl}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (creds.apiKey) {
    headers.Authorization = `Bearer ${creds.apiKey}`;
  }

  const invokeChat = async (useResponseFormat: boolean, includeMaxTokens: boolean) => {
    const payload: Record<string, unknown> = {
      model: creds.llmModel,
      temperature,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    };
    if (includeMaxTokens) {
      payload.max_tokens = maxTokens;
    }
    if (useResponseFormat) {
      payload.response_format = { type: 'json_object' };
    }

    const res = await fetchWithCheckedStatus(
      endpoint,
      {
        method: 'POST',
        headers,
        signal: options.signal,
        body: JSON.stringify(payload)
      },
      llmProvider.toUpperCase()
    );

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content?.trim() ?? '';
    if (!content) {
      throw new Error(`${llmProvider.toUpperCase()} returned an empty response.`);
    }
    return content;
  };

  const text = await withRetry(
    async () => {
      try {
        return await invokeChat(Boolean(options.jsonMode), true);
      } catch (err) {
        if (err instanceof ProviderHttpError && err.status === 400) {
          if (options.jsonMode && llmProvider === 'custom') {
            return await invokeChat(false, false);
          }
          // Fallback if a specific model caps max_tokens below 8192
          return await invokeChat(Boolean(options.jsonMode), false);
        }
        throw err;
      }
    },
    {
      maxAttempts: 3,
      signal: options.signal,
      onRetry: options.onRetry
    }
  );

  return { text, provider: llmProvider, model: creds.llmModel };
}

export async function testProviderConnection(
  settings: ProviderSettings,
  targetProvider?: ProviderId
): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const provider = targetProvider ?? settings.primaryProvider;
  if (provider === 'offline') {
    return {
      ok: true,
      message: 'Offline Heuristic Engine is ready locally (no API key required).',
      latencyMs: 1
    };
  }
  if (provider === 'local-whisper') {
    const model = settings.localWhisperModel || 'Xenova/whisper-base.en';
    return {
      ok: true,
      message: `Local In-Browser Whisper (${model}) is ready — downloads once on first meeting and runs locally without API keys.`,
      latencyMs: 1
    };
  }

  if (!hasRequiredApiKey(settings, provider)) {
    return {
      ok: false,
      message: `Please enter your ${provider.toUpperCase()} API key first.`,
      latencyMs: 0
    };
  }

  const creds = getProviderCredentials(settings, provider);
  const start = performance.now();

  try {
    if (provider === 'gemini') {
      await fetchWithCheckedStatus(
        `${creds.baseUrl}/models/${encodeURIComponent(creds.llmModel)}`,
        {
          method: 'GET',
          headers: {
            'x-goog-api-key': creds.apiKey
          }
        },
        'Gemini'
      );
      return {
        ok: true,
        message: `Connected to Gemini (${creds.llmModel}) successfully.`,
        latencyMs: Math.round(performance.now() - start)
      };
    }

    const headers: Record<string, string> = {};
    if (creds.apiKey) {
      headers.Authorization = `Bearer ${creds.apiKey}`;
    }
    await fetchWithCheckedStatus(
      `${creds.baseUrl}/models`,
      {
        method: 'GET',
        headers
      },
      provider.toUpperCase()
    );
    return {
      ok: true,
      message: `Connected to ${provider.toUpperCase()} (${creds.llmModel}) successfully.`,
      latencyMs: Math.round(performance.now() - start)
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      latencyMs: Math.round(performance.now() - start)
    };
  }
}
