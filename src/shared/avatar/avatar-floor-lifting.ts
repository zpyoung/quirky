/**
 * Floor reasons an `allowFloor` rule may remove. Spelled out here because shared code cannot
 * import the gate's own reason type.
 */
export type LiftableFloorReason =
  | 'destructive'
  | 'irreversible'
  | 'runs-command'
  | 'approved-action'

/** The reasons an `allowFloor` rule on each verb may lift. A verb not listed is never liftable. */
export const LIFTABLE: Readonly<Record<string, readonly LiftableFloorReason[]>> = {
  'worktree.rm': ['destructive', 'irreversible'],
  'heimdall.remove': ['destructive'],
  'automation.remove': ['destructive'],
  'orchestration.abandon': ['destructive'],
  'heimdall:command': ['destructive'],
  'approval.respond': ['approved-action', 'runs-command']
}

/** Of `heimdall:command`'s kinds, the only one an `allowFloor` rule may lift. */
export const LIFTABLE_HEIMDALL_COMMAND_KINDS = ['disarm'] as const

/** What a removal rule may require of its target's state, checked fresh at the call. */
export const AVATAR_RULE_CONDITION_VALUES = [
  'merged',
  'finished',
  'disabled',
  'disarmed',
  'stopped'
] as const

export type AvatarRuleCondition = (typeof AVATAR_RULE_CONDITION_VALUES)[number]

/** The conditions a rule on each verb may carry. `heimdall:command` takes none. */
export const REMOVAL_CONDITIONS: Readonly<Record<string, readonly AvatarRuleCondition[]>> = {
  'worktree.rm': ['merged'],
  'automation.remove': ['finished', 'disabled'],
  'heimdall.remove': ['disarmed', 'finished'],
  'orchestration.abandon': ['stopped'],
  'heimdall:command': []
}
