import type { AgentLaunchRequestId } from './agent-launch-request-id'

const picksByRequest = new Map<AgentLaunchRequestId, Readonly<Record<string, string>>>()

/**
 * Registers picks for the launch a request will start, before it exists. The request id is the
 * only handle a caller has when the host decides later whether, and under which session, the
 * chat opens.
 */
export function holdStructuredLaunchPicksForRequest(
  requestId: AgentLaunchRequestId,
  picks: Readonly<Record<string, string>>
): void {
  picksByRequest.set(requestId, picks)
}

/** The picks registered for a request, consumed by the launch that request starts. */
export function takeStructuredLaunchPicksForRequest(
  requestId: AgentLaunchRequestId
): Readonly<Record<string, string>> {
  const picks = picksByRequest.get(requestId)
  picksByRequest.delete(requestId)
  return picks ?? {}
}

/** Forgets a request's picks when no launch took them, such as a host that declined the chat. */
export function dropStructuredLaunchPicksForRequest(requestId: AgentLaunchRequestId): void {
  picksByRequest.delete(requestId)
}
