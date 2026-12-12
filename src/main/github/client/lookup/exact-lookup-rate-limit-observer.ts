import { AsyncLocalStorage } from 'node:async_hooks'
import { classifyPRRefreshError } from '../../pr-refresh-error-classification'

const observers = new AsyncLocalStorage<{ rateLimited: boolean }>()

/**
 * Runs `body` and reports whether an exact PR lookup inside it was rate limited, including one a
 * REST fallback then recovered from, which the lookup's own result no longer shows. Callers that
 * don't opt in see no difference.
 */
export async function observeExactLookupRateLimits<T>(
  body: () => Promise<T>
): Promise<{ value: T; rateLimited: boolean }> {
  const seen = { rateLimited: false }
  const value = await observers.run(seen, body)
  return { value, rateLimited: seen.rateLimited }
}

/** Records a failed exact lookup for the enclosing observer, if there is one. */
export function noteExactLookupFailure(err: unknown): void {
  const seen = observers.getStore()
  if (seen !== undefined && classifyPRRefreshError(err) === 'rate_limited') {
    seen.rateLimited = true
  }
}
