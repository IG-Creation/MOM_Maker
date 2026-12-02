import { describe, expect, it, vi } from 'vitest';
import {
  ProviderHttpError,
  extractJsonFromText,
  isRetryableError,
  withRetry
} from '../utils/retry';

describe('retry and JSON extraction utilities', () => {
  it('retries retryable errors with backoff and resolves when recovery succeeds', async () => {
    let calls = 0;
    const onRetry = vi.fn();

    const res = await withRetry(
      async () => {
        calls++;
        if (calls < 3) {
          throw new ProviderHttpError('Rate limited', 429, true);
        }
        return 'ok';
      },
      { maxAttempts: 4, baseDelayMs: 5, maxDelayMs: 15, onRetry }
    );

    expect(res).toBe('ok');
    expect(calls).toBe(3);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('does not retry non-retryable 401 auth errors', async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new ProviderHttpError('Invalid key', 401, false);
        },
        { maxAttempts: 3, baseDelayMs: 5 }
      )
    ).rejects.toThrow('Invalid key');

    expect(calls).toBe(1);
    expect(isRetryableError(new ProviderHttpError('Bad auth', 401, false))).toBe(false);
    expect(isRetryableError(new TypeError('Failed to fetch'))).toBe(true);
  });

  it('aborts cleanly without retrying when AbortSignal is triggered', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      withRetry(async () => 'never', {
        signal: controller.signal,
        maxAttempts: 3
      })
    ).rejects.toThrow();
  });

  it('extracts JSON wrapped in markdown fences or trailing prose', () => {
    const fenced = 'Here is the MOM:\n```json\n{"executiveSummary":"Done","topics":[]}\n```';
    expect(extractJsonFromText<{ executiveSummary: string }>(fenced).executiveSummary).toBe(
      'Done'
    );

    const trailingComma = 'Result: {"items":["a","b",],}';
    expect(extractJsonFromText<{ items: string[] }>(trailingComma).items).toEqual(['a', 'b']);

    expect(() => extractJsonFromText('')).toThrow();
  });
});
