import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROVIDER_SETTINGS } from '../storage/db';
import {
  generateLlmCompletion,
  isLikelyWhisperHallucination,
  parseTranscriptTextWithOffset,
  testProviderConnection,
  transcribeAudioSegment
} from '../services/providers';
import type { AudioSegmentRecord, ProviderSettings } from '../types/mom';

function makeSegment(overrides: Partial<AudioSegmentRecord> = {}): AudioSegmentRecord {
  return {
    id: 'seg_1',
    meetingId: 'mtg_1',
    index: 3,
    startOffsetSec: 3600, // 1 hour into meeting
    endOffsetSec: 3720,
    durationSec: 120,
    mimeType: 'audio/webm;codecs=opus',
    sizeBytes: 2048,
    rmsDb: -22,
    peak: 0.35,
    status: 'recorded',
    blob: new Blob(['mock audio data'], { type: 'audio/webm;codecs=opus' }),
    createdAt: new Date().toISOString(),
    ...overrides
  };
}

describe('multi-provider STT, LLM, error handling, and connection checks', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shifts Gemini transcript timestamps by segment start offset', () => {
    const lines = parseTranscriptTextWithOffset(
      '[00:15] Priya: We should scale the database.\n[01:10] Arjun: Agreed, read replica first.',
      7200, // 02:00:00
      10
    );

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      timestampSec: 7215,
      timestampLabel: '02:00:15',
      speaker: 'Priya',
      text: 'We should scale the database.',
      segmentIndex: 10
    });
    expect(lines[1].timestampLabel).toBe('02:01:10');
  });

  it('filters classic Whisper hallucinations on quiet clips', () => {
    expect(isLikelyWhisperHallucination('Thank you for watching.', -30)).toBe(true);
    expect(isLikelyWhisperHallucination('Please subscribe!', -20)).toBe(true);
    expect(isLikelyWhisperHallucination('short noise', -65)).toBe(true);
    expect(
      isLikelyWhisperHallucination('We agreed to deploy the API gateway on Friday.', -24)
    ).toBe(false);
  });

  it('transcribes an audio segment via Gemini inline audio and offsets timestamps', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: '[00:25] Elena: Rollout is locked for Monday.' }]
              }
            }
          ]
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const settings: ProviderSettings = {
      ...DEFAULT_PROVIDER_SETTINGS,
      primaryProvider: 'gemini',
      geminiApiKey: 'AIzaTestKey'
    };

    const result = await transcribeAudioSegment(makeSegment(), settings, {
      attendeesHint: 'Elena, Priya',
      previousTailText: 'Let us check launch readiness.'
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('generativelanguage.googleapis.com');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('AIzaTestKey');
    expect(result.lines[0].timestampLabel).toBe('01:00:25');
    expect(result.lines[0].speaker).toBe('Elena');
  });

  it('transcribes via OpenAI / Groq Whisper FormData with normalized MIME filename', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          segments: [
            { start: 12, end: 18, text: 'Action item: update SLA docs.' },
            { start: 20, end: 22, text: 'Thank you for watching.' }
          ]
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const settings: ProviderSettings = {
      ...DEFAULT_PROVIDER_SETTINGS,
      primaryProvider: 'groq',
      groqApiKey: 'gsk_test_key'
    };

    const result = await transcribeAudioSegment(makeSegment({ startOffsetSec: 120 }), settings);
    expect(result.lines).toHaveLength(1); // Hallucinated second segment filtered out
    expect(result.lines[0].timestampLabel).toBe('00:02:12');
    expect(result.lines[0].text).toBe('Action item: update SLA docs.');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    const body = init.body as FormData;
    const uploaded = body.get('file') as File;
    expect(uploaded.name).toBe('segment_3.webm');
    expect(uploaded.type).toBe('audio/webm');
  });

  it('retries 429 rate limit and fails fast on 401 unauthorized', async () => {
    const fetchRetryMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Rate limited', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"ok":true}' } }]
          }),
          { status: 200 }
        )
      );
    vi.stubGlobal('fetch', fetchRetryMock);

    const openaiSettings: ProviderSettings = {
      ...DEFAULT_PROVIDER_SETTINGS,
      primaryProvider: 'openai',
      openaiApiKey: 'sk-test'
    };

    const ok = await generateLlmCompletion('sys', 'user', openaiSettings, { jsonMode: true });
    expect(ok.text).toBe('{"ok":true}');
    expect(fetchRetryMock).toHaveBeenCalledTimes(2);

    const authFailMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 })
      );
    vi.stubGlobal('fetch', authFailMock);

    await expect(
      generateLlmCompletion('sys', 'user', openaiSettings, { jsonMode: true })
    ).rejects.toThrow('authentication failed (401)');
    expect(authFailMock).toHaveBeenCalledTimes(1);
  });

  it('falls back cleanly on custom OpenAI-compatible servers rejecting response_format', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('response_format unsupported', { status: 400 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"executiveSummary":"Local OK"}' } }]
          }),
          { status: 200 }
        )
      );
    vi.stubGlobal('fetch', fetchMock);

    const customSettings: ProviderSettings = {
      ...DEFAULT_PROVIDER_SETTINGS,
      primaryProvider: 'custom',
      customBaseUrl: 'http://localhost:11434/v1/',
      customModel: 'llama3.1'
    };

    const res = await generateLlmCompletion('sys', 'user', customSettings, { jsonMode: true });
    expect(res.text).toContain('Local OK');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('tests provider connectivity accurately across modes', async () => {
    const offlineCheck = await testProviderConnection(DEFAULT_PROVIDER_SETTINGS, 'offline');
    expect(offlineCheck.ok).toBe(true);

    const missingKeyCheck = await testProviderConnection(DEFAULT_PROVIDER_SETTINGS, 'gemini');
    expect(missingKeyCheck.ok).toBe(false);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));
    const okGemini = await testProviderConnection(
      { ...DEFAULT_PROVIDER_SETTINGS, geminiApiKey: 'AIza-ok' },
      'gemini'
    );
    expect(okGemini.ok).toBe(true);
    expect(okGemini.message).toContain('Connected to Gemini');
  });
});
