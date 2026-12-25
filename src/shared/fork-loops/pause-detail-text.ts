import { redactObjectiveExplanation, shownPauseDetail } from './adaptive-iteration-detail'
import { ADAPTIVE_PAUSE_DETAIL_TEXT, adaptivePauseDetailCode } from './adaptive-loop-text'
import { currentReason, withWholeLastItem } from './adaptive-signal-name'
import {
  loopReasonText,
  personNeededIn,
  reasonOf,
  refusalOf,
  type ReasonTextOf
} from './loop-reason-text'
import type { LoopSnapshot, PauseReason } from './loop-types'

type PausedLoop = Pick<LoopSnapshot, 'config'> & {
  pauseReason?: PauseReason | null
  pauseDetail?: string | null
  objective?: LoopSnapshot['objective'] | null
}

/**
 * What a pause says besides its reason, for a detail without a text of its own. A Standard loop's
 * is shown as it is, and undefined means that the reason already says it.
 */
export function wordedPauseDetail(loop: PausedLoop, textOf: ReasonTextOf): string | undefined {
  const { config, pauseReason, objective } = loop
  const shown = shownPauseDetail(loop)
  // these two list files, whose names can look like anything
  if (
    !config.adaptive ||
    !shown ||
    pauseReason === 'protected-path' ||
    pauseReason === 'checkpoint-recovery'
  ) {
    return shown
  }
  if (reasonOf(shown)?.problem === 'unnamed') {
    const refusal = refusalOf(shown)
    return refusal.problem === 'pause' && refusal.reason === pauseReason
      ? undefined
      : textOf(refusal)
  }
  const decided = objective?.decision?.explanation
  const isAboutThisGoal = decided === undefined || decided.objectiveRevision === objective?.revision
  const unmet = decided ? redactObjectiveExplanation(decided).unmet : []
  const detail = withWholeLastItem(shown, unmet)
  return (
    personNeededIn(detail, textOf) ??
    currentReason(isAboutThisGoal ? config.adaptive : undefined, { detail, unmet }, textOf)
  )
}

/** For the CLI and notifications; the UI translates its own. */
export function pauseDetailText(loop: PausedLoop): string | undefined {
  const code = adaptivePauseDetailCode(loop)
  return code === null ? wordedPauseDetail(loop, loopReasonText) : ADAPTIVE_PAUSE_DETAIL_TEXT[code]
}
