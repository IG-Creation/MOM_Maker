export class ProviderHttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, status: number, retryable: boolean) {
    super(message);
    this.name = 'ProviderHttpError';
    this.status = status;
    this.retryable = retryable;
  }
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  signal?: AbortSignal;
  onRetry?: (attempt: number, delayMs: number, error: Error) => void;
}

export function isRetryableError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return false;
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return false;
  }
  if (err instanceof ProviderHttpError) {
    return err.retryable;
  }
  if (err instanceof TypeError) {
    // Typical network error in fetch
    return true;
  }
  return false;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Operation aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Operation aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function withRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = options.baseDelayMs ?? 1200;
  const maxDelayMs = options.maxDelayMs ?? 15000;

  let lastError: Error = new Error('Unknown failure');

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw new DOMException('Operation aborted', 'AbortError');
    }

    try {
      return await operation();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      lastError = error;

      if (attempt >= maxAttempts || !isRetryableError(err)) {
        throw error;
      }

      const jitter = Math.floor(Math.random() * 250);
      const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1) + jitter);
      options.onRetry?.(attempt, delayMs, error);
      await sleep(delayMs, options.signal);
    }
  }

  throw lastError;
}

/**
 * Extracts and parses a JSON object/array from an LLM response that may wrap
 * JSON inside markdown code fences or explanatory prose.
 */
export function extractJsonFromText<T>(rawText: string): T {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Model returned an empty response instead of JSON.');
  }

  // 1. Direct parse
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Continue to fence / substring extraction
  }

  // 2. Markdown code fence
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim()) as T;
    } catch {
      // Continue
    }
  }

  // 3. Balanced outer object/array extraction
  const firstBrace = trimmed.indexOf('{');
  const firstBracket = trimmed.indexOf('[');
  const startCandidates = [firstBrace, firstBracket].filter((n) => n >= 0);
  if (startCandidates.length > 0) {
    const start = Math.min(...startCandidates);
    const openChar = trimmed[start];
    const closeChar = openChar === '{' ? '}' : ']';
    const end = trimmed.lastIndexOf(closeChar);
    if (end > start) {
      const candidate = trimmed.slice(start, end + 1);
      try {
        return JSON.parse(candidate) as T;
      } catch {
        // Attempt trailing comma cleanup before failing
        const cleaned = candidate.replace(/,\s*([}\]])/g, '$1');
        return JSON.parse(cleaned) as T;
      }
    }
  }

  throw new Error('Could not parse structured JSON from model response.');
}
