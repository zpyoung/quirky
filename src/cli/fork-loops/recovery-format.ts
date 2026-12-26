import {
  LOOP_RECOVERY_UNSUPPORTED_TEXT,
  lacksLoopRecovery,
  loopRecoveryOf,
  shownLoopWaits
} from '../../shared/fork-loops/loop-recovery-text'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'

/** Why an adaptive loop waits, in the loop panel's words, with commands that name what was read. */
export function formatLoopWaits(loop: LoopSnapshot, capabilities: readonly string[]): string[] {
  if (lacksLoopRecovery(loop, capabilities)) {
    return [LOOP_RECOVERY_UNSUPPORTED_TEXT]
  }
  const recovery = loopRecoveryOf(loop, capabilities)
  if (!recovery) {
    return []
  }
  const heading = loop.state === 'paused' ? 'Why it paused' : 'Needs attention'
  const offers = (wanted: 'retry' | 'cancel'): boolean =>
    recovery.items.some(({ actions }) =>
      actions.some(({ action, available }) => action === wanted && available)
    )
  const command = (verb: string): string =>
    `quirky loop ${verb} ${loop.id} --revision ${recovery.revision}`
  return [
    ...shownLoopWaits(recovery).map(
      ({ text, since }) => `${heading}: ${text}${since === null ? '' : ` (since ${since})`}`
    ),
    ...(offers('retry') ? [`  Resume: ${command('resume')}`] : []),
    ...(offers('cancel') ? [`  Stop: ${command('stop')}`] : [])
  ]
}
