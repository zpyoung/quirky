export const SHADOW_ACTIONS = [
  'continue',
  'wait',
  'change_approach',
  'independent_review',
  'fresh_context',
  'checkpoint_recovery',
  'escalate',
  'abstain'
] as const
export type ShadowAction = (typeof SHADOW_ACTIONS)[number]

const INTERVENTIONS: readonly ShadowAction[] = [
  'change_approach',
  'independent_review',
  'fresh_context',
  'checkpoint_recovery'
]

/** Changes how the agent works, so it needs a finding and a capability. */
export function isIntervention(action: ShadowAction): boolean {
  return INTERVENTIONS.includes(action)
}

export function isContextReset(action: ShadowAction | 'other'): boolean {
  return action === 'fresh_context' || action === 'checkpoint_recovery'
}
