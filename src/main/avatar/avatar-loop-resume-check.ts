import { z } from 'zod'
import { AvatarItemActionError, type AvatarItemActionRunner } from './avatar-item-action-errors'

/** What decides whether a paused loop may go on; other hosts may send less. */
const PAUSED_LOOP = z.looseObject({
  pauseReason: z.string().optional(),
  ownerDecisions: z.looseObject({ pending: z.unknown().optional() }).optional()
})

/** Resuming can't answer a question about the loop's files, and may accept a worse result. */
export async function assertMayResumeLoop(
  run: AvatarItemActionRunner,
  hostId: string,
  loopId: string,
  mode: 'settle' | 'user'
): Promise<void> {
  const loop = PAUSED_LOOP.safeParse(await run(hostId, 'loops:get', { loopId }))
  if (!loop.success) {
    throw new AvatarItemActionError('loop-unreadable', `Couldn't read loop ${loopId}.`)
  }
  if (loop.data.ownerDecisions?.pending !== undefined) {
    throw new AvatarItemActionError(
      'decision-pending',
      'This loop is waiting for a decision. Open the loop to make it.'
    )
  }
  if (mode === 'settle' && loop.data.pauseReason === 'checkpoint-recovery') {
    throw new AvatarItemActionError(
      'kind-is-yours',
      'Only you decide to keep a result that is worse than an earlier one.'
    )
  }
}
