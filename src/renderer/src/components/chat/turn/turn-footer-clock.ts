import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

/** The running turn's local-clock start, from the transport's own host clock for its exact turn. */
export type ChatLiveRun = { turnId: string; startedAt: number }

/**
 * The local instant a turn's running footer counts from, or null when none is verified.
 * Only the chat's live run carries a start the host clock has converted; a local chat's recorded
 * start is already on this clock. Any other remote turn's host stamp must never be compared with
 * this machine's clock, so it has no start here.
 */
export function chatFooterClockStart(input: {
  turnId: string | null
  recordedStartedAt: number
  target: RuntimeClientTarget
  liveRun: ChatLiveRun | undefined
}): number | null {
  const { turnId, liveRun } = input
  if (turnId !== null && liveRun !== undefined && liveRun.turnId === turnId) {
    return liveRun.startedAt
  }
  return input.target.kind === 'local' ? input.recordedStartedAt : null
}
