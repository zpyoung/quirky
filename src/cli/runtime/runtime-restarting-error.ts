import {
  isRuntimeRestartOverdue,
  type RuntimeRestartMarker
} from '../../shared/runtime-restart-marker'
import { RuntimeClientError } from './types'

/** The `restarting` field of errors and `quirky status`; `overdue` means Quirky may be down. */
export function runtimeRestartingData(
  restart: RuntimeRestartMarker,
  now: number
): { reason: RuntimeRestartMarker['reason']; since: string; overdue?: true } {
  return {
    reason: restart.reason,
    since: new Date(restart.writtenAt).toISOString(),
    ...(isRuntimeRestartOverdue(restart, now) ? { overdue: true as const } : {})
  }
}

/** Agents read this; it must not send them to `quirky open` or make them abandon the CLI. */
export function runtimeRestartingError(
  restart: RuntimeRestartMarker,
  now = Date.now()
): RuntimeClientError {
  if (isRuntimeRestartOverdue(restart, now)) {
    const seconds = Math.round((now - restart.writtenAt) / 1000)
    return new RuntimeClientError(
      'runtime_unavailable',
      `Quirky restarted ${seconds} s ago but hasn't come back, so it may be down. Your terminal session is still running.`,
      {
        requestSent: false,
        restarting: runtimeRestartingData(restart, now),
        nextSteps: [
          "Tell the user Quirky may need to be reopened. Run 'quirky open' only if they ask."
        ]
      }
    )
  }
  return new RuntimeClientError(
    'runtime_unavailable',
    'Quirky is restarting (an update or relaunch is in progress). Your terminal session is still running.',
    {
      requestSent: false,
      restarting: runtimeRestartingData(restart, now),
      nextSteps: ["Wait a few seconds and run the command again. Don't run 'quirky open'."]
    }
  )
}
