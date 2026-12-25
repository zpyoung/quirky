// Kept tool output goes once it is a week old even if no chat uses it any more, so the host looks
// itself, whether or not the module that keeps it is on.

import type { JournalHostDatabase } from '../../native-chat/agent-session-journal/journal-host-database'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/structured-agent-session-logger'
import { KeptOutputs } from './kept-outputs'

export const KEPT_OUTPUT_SWEEP_MS = 60 * 60 * 1000

/** Sweeps now and every hour, until the function it returns is called. */
export function startKeptOutputSweeps(
  journalDatabase: JournalHostDatabase,
  logger: StructuredAgentSessionLogger
): () => void {
  const kept = new KeptOutputs(() => journalDatabase)
  const sweep = (): void => {
    try {
      kept.dropExpired()
    } catch (error) {
      logger.warn('expired tool output could not be dropped', {
        scope: 'kept-output-sweep',
        error
      })
    }
  }
  sweep()
  const timer = setInterval(sweep, KEPT_OUTPUT_SWEEP_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}
