import type { SessionAccumulator } from './session-scanner-types'
import { arrayValue } from './session-scanner-values'

/** What one logged message adds to its session. */
export type GeminiMessageTally = Pick<
  SessionAccumulator,
  'messageCount' | 'totalTokens' | 'previewMessages'
>

/**
 * Gemini's JSONL is an update log keyed by message id, not a list of messages:
 * a later record replaces, removes or reorders earlier ones. Entries stay in
 * conversation order; a record without an id gets a symbol, so nothing replaces it.
 */
export type GeminiMessageLog = Map<string | symbol, GeminiMessageTally>

/** Drops the message and all after it; like Gemini's loader, an unknown id drops everything. */
export function rewindGeminiMessageLog(log: GeminiMessageLog, id: string): void {
  const keys = [...log.keys()]
  for (const key of keys.slice(Math.max(keys.indexOf(id), 0))) {
    log.delete(key)
  }
}

export function patchGeminiMessageLog(log: GeminiMessageLog, patch: Record<string, unknown>): void {
  for (const id of arrayValue(patch.removeIds)) {
    if (typeof id === 'string') {
      log.delete(id)
    }
  }
  for (const id of arrayValue(patch.orderIds)) {
    const tally = typeof id === 'string' ? log.get(id) : undefined
    if (typeof id === 'string' && tally) {
      log.delete(id)
      log.set(id, tally)
    }
  }
}
