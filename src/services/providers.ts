import type {
  AudioSegmentRecord,
  ProviderId,
  ProviderSettings,
  TranscriptLine
} from '../types/mom';
import { blobToBase64, normalizeAudioMimeAndExtension } from '../utils/audio';
import { ProviderHttpError, withRetry } from '../utils/retry';
import { createId, formatDuration, parseTimestampToSeconds } from '../utils/time';

const WHISPER_HALLUCINATION_PATTERNS = [
  /^thank you for watching[.!]?$/i,
  /^thanks for watching[.!]?$/i,
  /^please subscribe[.!]?$/i,
  /^subtitles by/i,
  /^amara\.org/i,
  /^mbc 뉴스/i,
  /^you$/i,
  /^\.+$/
];

export function isLikelyWhisperHallucination(text: string, rmsDb?: number): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (WHISPER_HALLUCINATION_PATTERNS.some((re) => re.test(trimmed))) {
    return true;
  }
  if (typeof rmsDb === 'number' && rmsDb < -58 && trimmed.split(/\s+/).length <= 6) {
    return true;
  }
  return false;
}

export function resolveEffectiveProviders(settings: ProviderSettings): {
  sttProvider: ProviderId;
  llmProvider: ProviderId;
} {
  if (settings.useSeparateProviders) {
    return {
      sttProvider: settings.sttProvider,
      llmProvider: settings.llmProvider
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
  if (provider === 'offline' || provider === 'custom') {
    return provider === 'custom' ? Boolean(settings.customBaseUrl.trim()) : true;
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

  for (const line of rawLines) {
    if (/^\[?SILENCE\]?$/i.test(line)) continue;

    // Match optional leading timestamp like [01:23] or 01:23 or [00:01:23] and optional speaker
    const match = line.match(
      /^(?:\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*[-–—]?\s*)?(?:([A-Za-z][A-Za-z0-9 ._-]{0,30}):\s+)?(.+)$/
    );

    let relativeSec = 0;
    let speaker = 'Speaker';
    let text = line;

    if (match) {
      if (match[1]) {
        relativeSec = parseTimestampToSeconds(match[1]);
      }
      if (match[2] && !/^\d+$/.test(match[2])) {
        speaker = match[2].trim();
      }
      text = (match[3] ?? line).trim();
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

export async function transcribeAudioSegment(
  segment: AudioSegmentRecord,
  settings: ProviderSettings,
  options: {
    previousTailText?: string;
    attendeesHint?: string;
    signal?: AbortSignal;
    onRetry?: (attempt: number, delayMs: number, error: Error) => void;
  } = {}
): Promise<{ lines: TranscriptLine[]; transcriptText: string; provider: ProviderId }> {
  const { sttProvider } = resolveEffectiveProviders(settings);

  if (sttProvider === 'offline') {
    throw new Error(
      'Offline mode does not run cloud audio transcription on recorded segments. Configure Gemini, OpenAI, or Groq in Settings, or paste/edit the transcript directly.'
    );
  }

  if (!hasRequiredApiKey(settings, sttProvider)) {
    throw new Error(
      `Missing API key for ${sttProvider.toUpperCase()}. Open Settings to add your key before transcribing audio.`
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
      ? `Previous segment ended with: "${options.previousTailText.trim().slice(-240)}". Continue smoothly without repeating it. `
      : '';

    const prompt = [
      'Transcribe this meeting audio segment completely and accurately.',
      attendeesClause,
      langClause,
      contextClause,
      'Format each turn on its own line as: [MM:SS] Speaker: spoken content.',
      'Use relative timestamps starting from [00:00] for this clip.',
      'Preserve all numbers, names, technical terms, decisions, and action items verbatim.',
      'If there is strictly no speech in this clip, reply with only: SILENCE'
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
                temperature: 0.1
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

        const text =
          data.candidates?.[0]?.content?.parts
            ?.map((p) => p.text ?? '')
            .join('\n')
            .trim() ?? '';
        return text;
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

  const parsedLines = await withRetry(
    async () => {
      const formData = new FormData();
      const fileBlob = new Blob([segment.blob], { type: mimeType });
      formData.append('file', fileBlob, `segment_${segment.index}.${extension}`);
      formData.append('model', creds.sttModel);
      formData.append('response_format', 'verbose_json');
      if (settings.language && settings.language !== 'auto') {
        formData.append('language', settings.language);
      }
      if (options.previousTailText?.trim()) {
        formData.append('prompt', options.previousTailText.trim().slice(-220));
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
          if (!txt || isLikelyWhisperHallucination(txt, segment.rmsDb)) continue;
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
        if (!isLikelyWhisperHallucination(txt, segment.rmsDb)) {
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
    signal?: AbortSignal;
    onRetry?: (attempt: number, delayMs: number, error: Error) => void;
  } = {}
): Promise<{ text: string; provider: ProviderId; model: string }> {
  const { llmProvider } = resolveEffectiveProviders(settings);
  if (llmProvider === 'offline') {
    throw new Error('Offline provider selected; use local heuristic synthesizer.');
  }

  if (!hasRequiredApiKey(settings, llmProvider)) {
    throw new Error(
      `Missing API key for ${llmProvider.toUpperCase()}. Configure your API key in Settings or switch to Offline Mode.`
    );
  }

  const creds = getProviderCredentials(settings, llmProvider);
  const temperature = options.temperature ?? 0.2;

  if (llmProvider === 'gemini') {
    const text = await withRetry(
      async () => {
        const generationConfig: Record<string, unknown> = {
          temperature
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

  const invokeChat = async (useResponseFormat: boolean) => {
    const payload: Record<string, unknown> = {
      model: creds.llmModel,
      temperature,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    };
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
        return await invokeChat(Boolean(options.jsonMode));
      } catch (err) {
        // Some custom OpenAI-compatible servers (e.g. older Ollama) reject response_format
        if (
          options.jsonMode &&
          llmProvider === 'custom' &&
          err instanceof ProviderHttpError &&
          err.status === 400
        ) {
          return await invokeChat(false);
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
