import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { reportWorkerTakeoverOncePerWindow } from '../../../shared/worker-terminal-takeover-report-gate'

const lastReportByPaneKey = new Map<string, number>()

// Fires only from the real-user-input signal (never xterm auto-replies, programmatic prompt
// delivery, resize, or output) and lands on the terminal-owning runtime, where the takeover is
// recorded durably in the orchestration DB.
export function reportWorkerTerminalUserInput(
  paneKey: string,
  runtimeEnvironmentId: string | null
): void {
  reportTakeover({ paneKey }, runtimeEnvironmentId)
}

/**
 * The same takeover, for a worker that IS a structured agent session.
 *
 * Addressed by SESSION, never by pane key: a structured worker's pane key is a random identity
 * credential held only in main, and handing it to a renderer to echo back would make it learnable
 * by anyone who can see a chat pane. The owning runtime resolves the session to its own pane key.
 */
export function reportStructuredSessionUserInput(
  sessionId: string,
  runtimeEnvironmentId: string | null
): void {
  reportTakeover({ sessionId }, runtimeEnvironmentId)
}

function reportTakeover(
  subject: { paneKey: string } | { sessionId: string },
  runtimeEnvironmentId: string | null
): void {
  // Gate per runtime too, so a pane rebound to another owner reports there.
  reportWorkerTakeoverOncePerWindow(
    lastReportByPaneKey,
    JSON.stringify([runtimeEnvironmentId, subject]),
    () =>
      callRuntimeRpc(
        runtimeEnvironmentId !== null
          ? { kind: 'environment', environmentId: runtimeEnvironmentId }
          : { kind: 'local' },
        'orchestration.workerTerminalUserInput',
        subject,
        { suppressFeatureInteraction: true, reuseRecentCompatibilityFailure: true }
      )
  )
}
