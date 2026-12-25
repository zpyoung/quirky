import type { EffectDecision, EffectQuestion } from './effect-receipts.js'

/** One case names a policy this version doesn't have. */
export const EFFECT_DECISION_FIXTURES: (EffectQuestion & {
  name: string
  expected: EffectDecision
})[]
