import type { Context } from '@quirky/plugin-sdk'

/** Distinguishes a launched session from an orchestrator that received its job. */
export function orchestratorLaunchFailure(
  launched: Awaited<ReturnType<Context['sessions']['launch']>>
): string | null {
  if (launched.status === 'refused') {
    return `Orchestrator could not start: ${launched.reason}`
  }
  if (launched.promptDelivered === false) {
    return `Orchestrator started, but its initial job was not delivered. Session ${launched.sessionId} may still be running; check that session before restarting.`
  }
  return null
}
