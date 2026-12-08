import type {
  AvatarRule,
  AvatarTurnOrigin,
  HoldReleaseOutcome,
  InboxItem,
  InboxItemState,
  ScreenContext
} from '../../shared/avatar/avatar-types'

export const AVATAR_GATE_ERROR_CODES = [
  'caller_not_allowed',
  'avatar_verb_refused',
  'avatar_rule_refused',
  'avatar_merge_not_allowed',
  'avatar_floor_declined',
  'avatar_floor_timed_out',
  'avatar_target_unresolved',
  'avatar_use_settle',
  'avatar_cannot_settle',
  'host_not_paired',
  'invalid_args',
  'avatar_state_changed',
  'client_cannot_verify',
  'not_on_host'
] as const
export type AvatarGateErrorCode = (typeof AVATAR_GATE_ERROR_CODES)[number]

/** Why the gate refuses `workstream.rule`: the host accepts rule changes only from you or the liaison. */
export const WORKSTREAM_RULE_REFUSAL =
  "Workstream rules are set by you or the workstream's liaison; ask the liaison with liaison_message."

/** A refusal from the gate. The tool returns it to the avatar as `{ok: false, error}`. */
export class AvatarGateError extends Error {
  readonly code: AvatarGateErrorCode
  readonly detail: Record<string, unknown> | undefined

  constructor(code: AvatarGateErrorCode, message: string, detail?: Record<string, unknown>) {
    super(message)
    this.name = 'AvatarGateError'
    this.code = code
    this.detail = detail
  }
}

/** The turn the avatar is in, as the runtime tracked its start. */
export type AvatarTurnContext = {
  turnId: string
  origin: AvatarTurnOrigin
  batchId: string | null
  /** Your message's text on a user turn, without the screen-context envelope. */
  userText: string | null
  screenContext: ScreenContext | null
  /** `avatarTargetKey`s of the targets the waking batch's items reference. */
  batchTargetKeys: string[]
}

/** What the gate reads about the avatar session. `AvatarRuntime` implements it. */
export type AvatarSessionPort = {
  currentSessionId(): string | null
  currentTurn(): AvatarTurnContext | null
}

/**
 * Releases held items, local or mirrored from a paired host. Settlement and `avatar.answer`
 * release holds only through this port; `AvatarHold` implements it.
 */
export type AvatarHoldPort = {
  release(
    itemIds: string[],
    outcome: HoldReleaseOutcome
  ): Promise<{ items: { itemId: string; state: InboxItemState | null }[] }>
}

/** One call of the `quirky` tool. `host` is a saved paired environment id; absent means this host. */
export type AvatarToolCall = { verb: string; args: unknown; host?: string }

export type AvatarGateResult = { result: unknown; checkId?: string }

/** What the gate tells an in-host verb about the call it passed. */
export type AvatarInHostContext = {
  sessionId: string
  turn: AvatarTurnContext | null
  /** Labels of the agents whose text this turn read, oldest first. */
  agentReads?: readonly string[]
}

/** Runs the avatar's in-host verbs once the gate has passed them. */
export type AvatarInHostPort = {
  run(verb: string, args: unknown, context: AvatarInHostContext): Promise<unknown>
  /** The rule a removal names, so the gate can hold before removing a narrowing one. */
  ruleForRemoval(ruleId: string): AvatarRule | null
  /** The inbox item a settle names, for its rule scope. */
  itemForSettle(itemId: string): InboxItem | null
}
