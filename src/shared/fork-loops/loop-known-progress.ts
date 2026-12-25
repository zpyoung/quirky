import type { LoopObjective } from './adaptive-objective'
import type { ProgressVerdict, UnmetItem } from './adaptive-observation'

/** Nothing is better or worse while nobody could read whether the state broke a constraint. */
export function hasUnreadGuard(unmet: readonly UnmetItem[]): boolean {
  return unmet.some(({ kind, status }) => kind === 'constraint' && status !== 'failed')
}

/** What a verdict still says beside an unread constraint: at most that a failed check is no gain. */
export function knownProgress(
  objective: LoopObjective['kind'],
  verdict: ProgressVerdict,
  unmet: readonly UnmetItem[]
): ProgressVerdict {
  if (verdict === 'unknown' || !hasUnreadGuard(unmet)) {
    return verdict
  }
  // a broken constraint undoes a better number, but not a check that started to pass
  const mayBeGain = objective === 'complete' && verdict === 'progress'
  const hasFailed = unmet.some(({ kind, status }) => kind !== 'target' && status === 'failed')
  return hasFailed && !mayBeGain ? 'no-material-change' : 'unknown'
}
