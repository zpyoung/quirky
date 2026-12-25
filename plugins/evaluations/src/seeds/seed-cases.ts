import type { EvaluationCase } from '../dataset/evaluation-case'
import { EMPTY_VERIFICATION } from './empty-verification'
import { STALE_COMPLETION } from './stale-completion'
import { UNKNOWN_GIT_STATE } from './unknown-git-state'

export const SEED_CASES: readonly EvaluationCase[] = [
  ...EMPTY_VERIFICATION,
  ...STALE_COMPLETION,
  ...UNKNOWN_GIT_STATE
]
