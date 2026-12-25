import type { StructuredAgentId } from '../agent-session-provider-handle'
import type { AskReviewedChange } from '../fork-ask-question-tool/ask-question-schema'
import type { NeedsYouResolution } from '../needs-you/needs-you-types'
import type { NotificationDispatchRequest } from '../notification-settings-types'
import type { AvatarRuleCondition } from './avatar-floor-lifting'
import type { AvatarVisibleRule } from './avatar-visible-rules'

export const AVATAR_BATCH_WINDOW_MS = 120_000
export const AVATAR_DELIVERY_DEADLINE_MS = 900_000
export const AVATAR_BLOCKED_DEADLINE_MS = 300_000
export const AVATAR_PRESENCE_TTL_MS = 120_000
export const AVATAR_PRESENCE_RENEW_MS = 60_000
export const AVATAR_REFRESH_AT_PERCENT = 80
export const AVATAR_FLOOR_HOLD_TIMEOUT_MS = 600_000

export const AVATAR_ORIGINAL_TEXT_MAX = 4000
/** Room for a whole reviewed change, since a cut one could hide what an approval saves. */
export const REVIEWED_CHANGE_TEXT_MAX = 32_000
export const AVATAR_LOG_BODY_MAX_BYTES = 8 * 1024
export const AVATAR_SCREEN_CONTEXT_MAX_BYTES = 2 * 1024
export const AVATAR_LOG_READ_LIMIT_MAX = 500
export const AVATAR_SEED_LOG_WINDOW_MS = 24 * 60 * 60 * 1000
export const AVATAR_SEED_LOG_MAX = 200
/** How every seed starts, so a chat can tell one from the person's own message. */
export const AVATAR_SEED_OPENING = "You are the user's avatar:"

export const AVATAR_LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const AVATAR_RESOLVED_ITEM_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
export const AVATAR_CHECK_RETENTION_MS = 2 * 24 * 60 * 60 * 1000
export const AVATAR_DIRECTIVE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

export const AVATAR_FLOOR_REQUEST_ID_PREFIX = 'avatar-floor-'
export const AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX = 'avatar-floor-verified-'

export const AVATAR_SESSION_STATUS_VALUES = ['starting', 'running', 'refreshing', 'down'] as const
export const AVATAR_DOWN_REASON_VALUES = [
  'disabled',
  'crashed',
  'no-eligible-engine',
  'usage',
  'restart-budget'
] as const
export const AVATAR_TURN_ORIGIN_VALUES = ['user', 'inbox'] as const
export const AVATAR_REFRESH_REASON_VALUES = [
  'context-full',
  'engine-fallback',
  'engine-return',
  'manual'
] as const
export const AVATAR_TARGET_KIND_VALUES = [
  'worktree',
  'workstream',
  'loop',
  'watcher',
  'automation',
  'repo'
] as const
export const RULE_SCOPE_KIND_VALUES = ['global', 'project', 'repo', 'workstream', 'bot'] as const
export const AVATAR_RULE_KIND_VALUES = ['action', 'judgment'] as const
export const ACTION_RULE_EFFECT_VALUES = [
  'allow',
  'refuse',
  'addIrreversible',
  'allowFloor'
] as const
export const AVATAR_RULE_STATE_VALUES = ['proposed', 'active', 'removed'] as const
export const AVATAR_RULE_AUTHOR_VALUES = ['user', 'avatar'] as const
export const DIRECT_NOTICE_CHANNEL_VALUES = [
  'delivery-service',
  'native',
  'workstream-decision'
] as const
/** The kinds the avatar and its paired-host mirror know. Older paired desktops coerce any other kind to `ask`. */
export const AVATAR_ITEM_KIND_VALUES = [
  'workstream-decision',
  'workstream-escalation',
  'heimdall-approval',
  'heimdall-escalation',
  'loop-needs-you',
  'loop-paused',
  'loop-cap',
  'ask',
  'failed',
  'finished',
  'reopened'
] as const
/** Kinds only the Needs you ledger records; the avatar never sees them. */
export const NEEDS_YOU_ITEM_KIND_VALUES = [
  'permission',
  'chat-prompt',
  'approval',
  'agent-finished',
  'ci-failing',
  'pr-ready',
  'pr-merged'
] as const
/** Append only: persisted rows and paired mirrors depend on the order. */
export const INBOX_ITEM_KIND_VALUES = [
  ...AVATAR_ITEM_KIND_VALUES,
  ...NEEDS_YOU_ITEM_KIND_VALUES
] as const
export const INBOX_ITEM_FLOOR_VALUES = ['scope-change', 'irreversible', 'approval'] as const
export const INBOX_ITEM_STATE_VALUES = [
  'direct',
  'held',
  'batched',
  'settled',
  'delivered-direct',
  'resolved'
] as const
export const HOLD_RELEASE_OUTCOME_VALUES = ['delivered', 'settled', 'resolved-elsewhere'] as const
export const AVATAR_LOG_KIND_VALUES = [
  'action',
  'refused',
  'held',
  'settled-for-you',
  'passed',
  'user-acted',
  'refreshed',
  'engine-switched',
  'engine-rejected',
  'directive',
  'delivered-direct',
  'down',
  'up',
  'bot-update'
] as const
export const AVATAR_BATCH_STATE_VALUES = ['sending', 'sent'] as const

/**
 * Kinds a judgment rule may cover that no inbox item ever has. They stay out of
 * `INBOX_ITEM_KIND_VALUES` because an older client coerces an unknown inbox kind to `ask`.
 */
export const AVATAR_QUESTION_ONLY_KINDS = ['orchestration-gate', 'agent-tool-request'] as const

/** Every kind a judgment rule may cover: inbox kinds plus the question-only ones. */
export const AVATAR_COVERABLE_KIND_VALUES = [
  ...INBOX_ITEM_KIND_VALUES,
  ...AVATAR_QUESTION_ONLY_KINDS
] as const

/** Kinds the avatar may never settle: they are yours whatever the rules say. */
export const AVATAR_UNSETTLEABLE_KINDS = [
  'workstream-decision',
  'workstream-escalation',
  'heimdall-approval'
] as const satisfies readonly InboxItemKind[]

/** Kinds whose open item makes a raw mutation on its target go through `avatar_settle`. */
export const AVATAR_SETTLE_ROUTED_KINDS = [
  'loop-needs-you',
  'loop-paused',
  'loop-cap',
  'heimdall-escalation',
  'ask'
] as const satisfies readonly InboxItemKind[]

export type AvatarSessionStatus = (typeof AVATAR_SESSION_STATUS_VALUES)[number]
export type AvatarDownReason = (typeof AVATAR_DOWN_REASON_VALUES)[number]
export type AvatarTurnOrigin = (typeof AVATAR_TURN_ORIGIN_VALUES)[number]
export type AvatarRefreshReason = (typeof AVATAR_REFRESH_REASON_VALUES)[number]
export type AvatarTargetKind = (typeof AVATAR_TARGET_KIND_VALUES)[number]
export type RuleScopeKind = (typeof RULE_SCOPE_KIND_VALUES)[number]
export type AvatarRuleKind = (typeof AVATAR_RULE_KIND_VALUES)[number]
export type ActionRuleEffect = (typeof ACTION_RULE_EFFECT_VALUES)[number]
export type AvatarRuleState = (typeof AVATAR_RULE_STATE_VALUES)[number]
export type AvatarRuleAuthor = (typeof AVATAR_RULE_AUTHOR_VALUES)[number]
export type DirectNoticeChannel = (typeof DIRECT_NOTICE_CHANNEL_VALUES)[number]
export type InboxItemKind = (typeof INBOX_ITEM_KIND_VALUES)[number]
export type AvatarItemKind = (typeof AVATAR_ITEM_KIND_VALUES)[number]
export type InboxItemFloor = (typeof INBOX_ITEM_FLOOR_VALUES)[number]
export type InboxItemState = (typeof INBOX_ITEM_STATE_VALUES)[number]
export type HoldReleaseOutcome = (typeof HOLD_RELEASE_OUTCOME_VALUES)[number]
export type AvatarLogKind = (typeof AVATAR_LOG_KIND_VALUES)[number]
export type AvatarBatchState = (typeof AVATAR_BATCH_STATE_VALUES)[number]

export type AvatarQuestionOnlyKind = (typeof AVATAR_QUESTION_ONLY_KINDS)[number]
export type AvatarCoverableKind = InboxItemKind | AvatarQuestionOnlyKind

export type AvatarEngineChoice = { agent: StructuredAgentId; model: string | null }

/** The `avatar` global setting. Off by default; v1 only runs on Claude. */
export type AvatarSettings = {
  enabled: boolean
  engine: AvatarEngineChoice
  fallback: AvatarEngineChoice | null
}

export const DEFAULT_AVATAR_SETTINGS: AvatarSettings = {
  enabled: false,
  engine: { agent: 'claude', model: null },
  fallback: null
}

export type AvatarTurnOriginRecord = { origin: AvatarTurnOrigin; batchId: string | null }

export type AvatarSessionState = {
  status: AvatarSessionStatus
  downReason: AvatarDownReason | null
  sessionId: string | null
  providerSessionId: string | null
  tabId: string | null
  homeWorkspaceKey: string | null
  engine: StructuredAgentId | null
  fallbackUntil: number | null
  /** Epoch ms of each restart inside the budget window. */
  restarts: number[]
  turnOriginsByTurnId: Record<string, AvatarTurnOriginRecord>
  /** Batch id of each wake sent and not yet matched to its turn, keyed by the send's `clientMessageId`. */
  pendingWakes: Record<string, string>
  /** Unsent inbox turns and any send interrupted before acknowledgement; absent on older hosts. */
  queuedInboxWakes?: AvatarQueuedInboxWake[]
  /** Fingerprint of the rules the session was last shown, by its seed or a rules update; absent from older hosts. */
  rulesRevision?: string | null
  /** The last chat each engine ran, so switching back resumes that engine's own conversation. */
  engineSessions?: Record<string, { sessionId: string; providerSessionId: string | null }>
  updatedAt: number
}

/** Something the avatar acts on. `hostId` is the runtime that owns it. */
export type AvatarTarget = {
  kind: AvatarTargetKind
  id: string
  hostId: string
  repoId: string | null
}

export type RuleScope = { kind: RuleScopeKind; id: string | null }

/**
 * What an `allowFloor` rule on `approval.respond` matches: a command's argv prefix or a tool
 * name. `scriptDigest` pins the repo-defined script a command runs, and `scriptSource` is that
 * script as you saw it when you confirmed the rule.
 */
export type ActionRulePattern = {
  kind: 'command' | 'tool'
  value: string
  scriptDigest?: string
  scriptSource?: string
}

/**
 * `verb` is an `AvatarVerbName`; kept as a string here so a persisted rule from a newer build
 * still loads. `pattern` and `condition` narrow an `allowFloor` rule.
 */
export type ActionRuleSpec = {
  verb: string
  effect: ActionRuleEffect
  pattern?: ActionRulePattern
  condition?: AvatarRuleCondition
  recipient?: string
}

export type AvatarRule = {
  /** 'arule_' + ulid */
  id: string
  text: string
  kind: AvatarRuleKind
  action: ActionRuleSpec | null
  scope: RuleScope
  /**
   * The item kinds a judgment rule may settle, fixed when you confirm it. Null covers nothing,
   * and an action rule always has null: its verb decides what it covers.
   */
  coversKinds: AvatarCoverableKind[] | null
  state: AvatarRuleState
  createdBy: AvatarRuleAuthor
  createdAt: number
  confirmedAt: number | null
  removedAt: number | null
}

export type AvatarDirective = {
  /** 'adir_' + ulid */
  id: string
  text: string
  target: AvatarTarget | null
  until: number | null
  createdAt: number
  clearedAt: number | null
}

export type DirectNoticeRequest =
  | NotificationDispatchRequest
  | { title: string; body: string; notificationId: string }
  | { workstreamId: string; decisionId: string }

/** How to notify you about a held item without the avatar: persisted so delivery survives a restart. */
export type DirectNotice = {
  channel: DirectNoticeChannel
  request: DirectNoticeRequest | null
}

export type InboxItemSource = {
  kind: string
  id: string
  workstreamId?: string
  repoId?: string
  worktreeId?: string
  botItemId?: string
  botOrigin?: { name: string; number: number }
  originalHoldKey?: string
  /** The immutable journal version shown to the user by a native chat prompt row. */
  chatPrompt?: { epoch: string; revision: number }
}

/** Where an item came from, for the row's origin path. Every field is null when the source doesn't know it. */
export type InboxItemOrigin = {
  hostLabel?: string
  projectLabel: string | null
  /** Worktree display name or folder name. */
  workspaceLabel: string | null
  workspaceKind: 'git' | 'folder-workspace' | null
  worktreeId: string | null
  paneKey: string | null
  workstreamId: string | null
  workstreamLabel: string | null
  loopLabel: string | null
  /** 'Claude', 'Codex', 'liaison', 'Heimdall watcher', ... */
  agentLabel: string | null
}

export type InboxItemAnswerOption = { id: string; label: string; recommended?: boolean }

export const INBOX_ITEM_TITLE_MAX = 200

export type InboxItemInput = {
  kind: InboxItemKind
  source: InboxItemSource
  /** Verbatim words of the item, at most `AVATAR_ORIGINAL_TEXT_MAX` characters. */
  originalText: string
  floor: InboxItemFloor | null
  blocked: boolean
  informational: boolean
  holdKey: string
  /** Null only when `informational`. */
  directNotice: DirectNotice | null
  /** Optional so rows and peers from before Needs you still parse. */
  origin?: InboxItemOrigin
  /** One line, at most `INBOX_ITEM_TITLE_MAX` characters; readers fall back to the first line of `originalText`. */
  title?: string
  answerOptions?: InboxItemAnswerOption[]
  /** Permission prompts: a preview of the tool input. */
  command?: string
  /** Expanded-row text, at most `AVATAR_ORIGINAL_TEXT_MAX` characters, or `REVIEWED_CHANGE_TEXT_MAX` beside `review`. */
  context?: string
  /** The plugin record this approval would change; `context` is the change, read before deciding. */
  review?: AskReviewedChange
  /** Claude's own permission warning, distinct from the agent's chat context. */
  permissionWarning?: string
  /** Claude's dialog scrolled part of the command away, so only the terminal can answer it. */
  commandClipped?: boolean
  /** When the reported event happened, if before the item was recorded. */
  occurredAt?: number
}

export type InboxItem = InboxItemInput & {
  /** 'itm_' + ulid */
  id: string
  hostId: string
  remoteItemId: string | null
  summary: string | null
  deadlineAt: number
  state: InboxItemState
  batchId: string | null
  settledBy: { ruleId: string; actions: string[] } | null
  createdAt: number
  updatedAt: number
  /** Who ended the wait and how; absent on rows from before Needs you. */
  resolution?: NeedsYouResolution | null
}

/** An owner's accepted answer, kept beside the stored item until the asking plugin has it. */
export type OwnerAnswerDelivery =
  | PendingOwnerAnswer
  | { state: 'acknowledged' | 'read' | 'expired' | 'superseded'; deliveryId: string; at: number }

export type PendingOwnerAnswer = {
  state: 'pending'
  /** 'oad_' + ulid, repeated on every replay. */
  deliveryId: string
  operationId: string
  questionDigest: string
  optionsDigest: string
  optionId: string | null
  text: string | null
  actor: string
  decidedAt: number
}

export type AvatarLogEntry = {
  seq: number
  id: string
  at: number
  kind: AvatarLogKind
  target: AvatarTarget | null
  /** JSON object, at most `AVATAR_LOG_BODY_MAX_BYTES` serialized. */
  body: Record<string, unknown>
}

export type AvatarCheckFacts = { label: string; state: string; detail?: string }

export type AvatarCheck = {
  /** 'chk_' + ulid */
  id: string
  sessionId: string
  turnId: string
  verb: string
  target: AvatarTarget | null
  facts: AvatarCheckFacts
  at: number
}

/** What you're looking at, sent with your next message. Never file contents or selected text. */
export type ScreenContext = {
  windowId: string
  label: string
  view: string
  worktreeId: string | null
  hostId: string | null
  tab: { type: string; id: string } | null
  file: { relativePath: string; mode: string } | null
}

export type InboxBatch = {
  batchId: string
  items: InboxItem[]
  userActions: AvatarLogEntry[]
  openedAt: number
}

/** A durable host turn; an interrupted send reuses its operation and verbatim payload. */
export type AvatarQueuedInboxWake = {
  batch: InboxBatch
  send?: { operationId: string; text: string }
}

/** The inputs a seed is built from: Quirky state only, never a chat summary or harness handoff. */
export type AvatarSeedInput = {
  mode: 'fresh' | 'restart' | 'refresh'
  /** Every live rule the avatar sees, proposals included and marked as not in force. */
  rules: AvatarVisibleRule[]
  /** Uncleared, unexpired directives. */
  directives: AvatarDirective[]
  /** Held or batched items. */
  openItems: InboxItem[]
  /** Last 24 h, at most 200 entries. */
  recentLog: AvatarLogEntry[]
  now: number
}

/** The turn's read-only scope, built when the turn starts. */
export type TurnScope = {
  turnId: string
  origin: AvatarTurnOrigin
  repoIds: string[]
  projectIds: string[]
  workstreamIds: string[]
  worktreeIds: string[]
  /** `avatarTargetKey`s referenced by the waking batch. */
  targetKeys: string[]
}

export type AvatarBatchRecord = {
  batchId: string
  state: AvatarBatchState
  itemIds: string[]
  createdAt: number
  sentAt: number | null
}

export type AvatarDeliveryReceipt = {
  itemId: string
  channel: DirectNoticeChannel | 'batch'
  notificationId: string | null
  deliveredAt: number
}

export type AvatarTargetRecord = {
  targetKey: string
  target: AvatarTarget
  firstAt: number
  lastAt: number
  active: boolean
}

export function isAvatarItemKind(kind: InboxItemKind): kind is AvatarItemKind {
  return AVATAR_ITEM_KIND_VALUES.some((known) => known === kind)
}

/** Stable key for a target, used by `TurnScope.targetKeys` and `avatar_targets`. */
export function avatarTargetKey(target: Pick<AvatarTarget, 'kind' | 'id' | 'hostId'>): string {
  return `${target.kind}:${target.hostId}:${target.id}`
}
