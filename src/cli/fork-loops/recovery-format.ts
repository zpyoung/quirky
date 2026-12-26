import {
  LOOP_RECOVERY_UNSUPPORTED_TEXT,
  lacksLoopRecovery,
  loopRecoveryOf,
  shownLoopWaits
} from '../../shared/fork-loops/loop-recovery-text'
import type { LoopSnapshot, PauseReason } from '../../shared/fork-loops/loop-types'

const RAISE_LIMIT_FLAG: Partial<Record<PauseReason, string>> = {
  'cap-cost': '--max-cost <usd>',
  'cap-time': '--max-minutes <n>'
}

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
  const command = (verb: string, flags = ''): string =>
    `quirky loop ${verb} ${loop.id}${flags} --revision ${recovery.revision}`
  const isAtLimit = recovery.items.some(({ actions }) =>
    actions.some(({ reason }) => reason === 'raise-loop-limit')
  )
  const limitFlag = loop.pauseReason && RAISE_LIMIT_FLAG[loop.pauseReason]
  return [
    ...shownLoopWaits(recovery)
      // the race line already says it, except of a race that still counts as running
      .filter(
        ({ cause }) => cause !== 'loop_race_worker_unverified' || loop.race?.state === 'running'
      )
      .map(({ text, since }) => `${heading}: ${text}${since === null ? '' : ` (since ${since})`}`),
    ...(isAtLimit && loop.pauseReason === 'cap-iterations'
      ? [`  Resume: ${command('resume', ' --add-iterations <n>')}`]
      : []),
    ...(isAtLimit && limitFlag
      ? [`  Raise the limit, then resume: quirky loop edit ${loop.id} ${limitFlag}`]
      : []),
    ...(offers('retry') ? [`  Resume: ${command('resume')}`] : []),
    ...(offers('cancel') ? [`  Stop: ${command('stop')}`] : [])
  ]
}
