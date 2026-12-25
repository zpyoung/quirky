import { z } from 'zod'
import { BotGmailMailboxSchema } from '../bots/bot-gmail-config'
import { needsYouResolutionSchema } from '../needs-you/needs-you-schema'
import { openEnum, salvagingArray } from '../zod-salvage'
import type { NotificationDispatchRequest } from '../notification-settings-types'
import { AVATAR_RULE_CONDITION_VALUES } from './avatar-floor-lifting'
import {
  ACTION_RULE_EFFECT_VALUES,
  AVATAR_BATCH_STATE_VALUES,
  AVATAR_DOWN_REASON_VALUES,
  AVATAR_LOG_KIND_VALUES,
  AVATAR_QUESTION_ONLY_KINDS,
  AVATAR_RULE_AUTHOR_VALUES,
  AVATAR_RULE_KIND_VALUES,
  AVATAR_RULE_STATE_VALUES,
  AVATAR_SESSION_STATUS_VALUES,
  AVATAR_TARGET_KIND_VALUES,
  AVATAR_TURN_ORIGIN_VALUES,
  DIRECT_NOTICE_CHANNEL_VALUES,
  INBOX_ITEM_FLOOR_VALUES,
  INBOX_ITEM_KIND_VALUES,
  INBOX_ITEM_STATE_VALUES,
  RULE_SCOPE_KIND_VALUES,
  type ActionRuleSpec,
  type AvatarBatchRecord,
  type AvatarCheck,
  type AvatarDirective,
  type AvatarEngineChoice,
  type AvatarLogEntry,
  type AvatarRule,
  type AvatarSessionState,
  type AvatarSettings,
  type AvatarTarget,
  type DirectNotice,
  type InboxItem,
  type InboxItemAnswerOption,
  type InboxItemInput,
  type InboxItemOrigin,
  type InboxItemSource,
  type RuleScope,
  type ScreenContext
} from './avatar-types'

const avatarEngineChoiceSchema: z.ZodType<AvatarEngineChoice, unknown> = z.looseObject({
  agent: z.string(),
  model: z.string().nullable()
})

export const avatarSettingsSchema: z.ZodType<AvatarSettings, unknown> = z.looseObject({
  enabled: z.boolean(),
  engine: avatarEngineChoiceSchema,
  fallback: avatarEngineChoiceSchema.nullable()
})

export const avatarSessionStateSchema: z.ZodType<AvatarSessionState, unknown> = z.looseObject({
  status: openEnum(AVATAR_SESSION_STATUS_VALUES, 'down'),
  downReason: openEnum(AVATAR_DOWN_REASON_VALUES, 'crashed').nullable(),
  sessionId: z.string().nullable(),
  providerSessionId: z.string().nullable(),
  tabId: z.string().nullable(),
  homeWorkspaceKey: z.string().nullable(),
  engine: z.string().nullable(),
  fallbackUntil: z.number().nullable(),
  restarts: z.array(z.number()),
  turnOriginsByTurnId: z.record(
    z.string(),
    z.looseObject({
      origin: openEnum(AVATAR_TURN_ORIGIN_VALUES, 'user'),
      batchId: z.string().nullable()
    })
  ),
  // state written before the field existed has no wakes in flight
  pendingWakes: z.record(z.string(), z.string()).catch({}),
  queuedInboxWakes: z
    .array(
      z.looseObject({
        batch: z.lazy(() =>
          z.looseObject({
            batchId: z.string(),
            items: z.array(inboxItemSchema),
            userActions: z.array(avatarLogEntrySchema),
            openedAt: z.number()
          })
        ),
        send: z.looseObject({ operationId: z.string(), text: z.string() }).optional()
      })
    )
    .optional()
    .catch([]),
  // a session seeded before the field existed is sent the current rules on its next turn
  rulesRevision: z.string().nullable().catch(null),
  // state written before Mercury existed remembers no other engine's chat
  engineSessions: z
    .record(
      z.string(),
      z.looseObject({ sessionId: z.string(), providerSessionId: z.string().nullable() })
    )
    .optional()
    .catch(undefined),
  updatedAt: z.number()
})

// an unknown target kind degrades to 'repo', whose key never collides with a real non-repo target
export const avatarTargetSchema: z.ZodType<AvatarTarget, unknown> = z.looseObject({
  kind: openEnum(AVATAR_TARGET_KIND_VALUES, 'repo'),
  id: z.string(),
  hostId: z.string(),
  repoId: z.string().nullable()
})

export const ruleScopeSchema: z.ZodType<RuleScope, unknown> = z.looseObject({
  kind: openEnum(RULE_SCOPE_KIND_VALUES, 'workstream'),
  id: z.string().nullable()
})

const actionRulePatternSchema = z.looseObject({
  kind: z.enum(['command', 'tool']),
  value: z.string(),
  scriptDigest: z.string().optional(),
  scriptSource: z.string().optional()
})

const actionRuleConditionSchema = z.enum(AVATAR_RULE_CONDITION_VALUES)

/**
 * An unknown effect degrades to the one that only ever holds for you. A pattern or condition this
 * build can't read does the same, so a rule never authorizes under limits it can't enforce; a
 * refuse stays a refuse.
 */
export const actionRuleSpecSchema: z.ZodType<ActionRuleSpec, unknown> = z
  .looseObject({
    verb: z.string(),
    effect: openEnum(ACTION_RULE_EFFECT_VALUES, 'addIrreversible'),
    pattern: z.unknown().optional(),
    condition: z.unknown().optional(),
    recipient: z.unknown().optional()
  })
  .transform(({ pattern, condition, effect, recipient, ...rest }): ActionRuleSpec => {
    const parsedPattern =
      pattern === undefined || pattern === null ? null : actionRulePatternSchema.safeParse(pattern)
    const parsedCondition =
      condition === undefined || condition === null
        ? null
        : actionRuleConditionSchema.safeParse(condition)
    const parsedRecipient =
      recipient === undefined ? null : BotGmailMailboxSchema.safeParse(recipient)
    const unreadable =
      parsedPattern?.success === false ||
      parsedCondition?.success === false ||
      parsedRecipient?.success === false
    return {
      ...rest,
      effect: unreadable && effect !== 'refuse' ? 'addIrreversible' : effect,
      ...(parsedPattern?.success ? { pattern: parsedPattern.data } : {}),
      ...(parsedCondition?.success ? { condition: parsedCondition.data } : {}),
      ...(parsedRecipient?.success ? { recipient: parsedRecipient.data } : {})
    }
  })

// unknown kind and author degrade to values that can never authorize a settlement
export const avatarRuleSchema: z.ZodType<AvatarRule, unknown> = z.looseObject({
  id: z.string(),
  text: z.string(),
  kind: openEnum(AVATAR_RULE_KIND_VALUES, 'judgment'),
  action: actionRuleSpecSchema.nullable(),
  scope: ruleScopeSchema,
  // a record from before coverage existed, or a kind this build doesn't know, covers less
  coversKinds: salvagingArray(z.enum([...INBOX_ITEM_KIND_VALUES, ...AVATAR_QUESTION_ONLY_KINDS]))
    .nullish()
    .transform((kinds) => kinds ?? null),
  state: openEnum(AVATAR_RULE_STATE_VALUES, 'proposed'),
  createdBy: openEnum(AVATAR_RULE_AUTHOR_VALUES, 'avatar'),
  createdAt: z.number(),
  confirmedAt: z.number().nullable(),
  removedAt: z.number().nullable()
})

export const avatarDirectiveSchema: z.ZodType<AvatarDirective, unknown> = z.looseObject({
  id: z.string(),
  text: z.string(),
  target: avatarTargetSchema.nullable(),
  until: z.number().nullable(),
  createdAt: z.number(),
  clearedAt: z.number().nullable()
})

const notificationDispatchRequestSchema = z.custom<NotificationDispatchRequest>(
  (value) =>
    typeof value === 'object' &&
    value !== null &&
    'source' in value &&
    typeof value.source === 'string',
  { message: 'invalid notification dispatch request' }
)

export const directNoticeSchema: z.ZodType<DirectNotice, unknown> = z.looseObject({
  channel: openEnum(DIRECT_NOTICE_CHANNEL_VALUES, 'delivery-service'),
  request: z
    .union([
      notificationDispatchRequestSchema,
      z.looseObject({ title: z.string(), body: z.string(), notificationId: z.string() }),
      z.looseObject({ workstreamId: z.string(), decisionId: z.string() })
    ])
    .nullable()
})

const inboxItemSourceSchema: z.ZodType<InboxItemSource, unknown> = z.looseObject({
  kind: z.string(),
  id: z.string(),
  workstreamId: z.string().optional(),
  repoId: z.string().optional(),
  worktreeId: z.string().optional(),
  botItemId: z.string().optional(),
  botOrigin: z.object({ name: z.string(), number: z.number().int().positive() }).optional(),
  originalHoldKey: z.string().optional(),
  chatPrompt: z.object({ epoch: z.string(), revision: z.number().int().positive() }).optional()
})

const inboxItemOriginSchema: z.ZodType<InboxItemOrigin, unknown> = z.looseObject({
  hostLabel: z.string().optional(),
  projectLabel: z.string().nullable(),
  workspaceLabel: z.string().nullable(),
  // a kind a newer build adds reads as a git worktree, the common case
  workspaceKind: openEnum(['git', 'folder-workspace'], 'git').nullable(),
  worktreeId: z.string().nullable(),
  paneKey: z.string().nullable(),
  workstreamId: z.string().nullable(),
  workstreamLabel: z.string().nullable(),
  loopLabel: z.string().nullable(),
  agentLabel: z.string().nullable()
})

const inboxItemAnswerOptionSchema: z.ZodType<InboxItemAnswerOption, unknown> = z.looseObject({
  id: z.string(),
  label: z.string(),
  recommended: z.boolean().optional()
})

const inboxItemInputShape = {
  kind: openEnum(INBOX_ITEM_KIND_VALUES, 'ask'),
  source: inboxItemSourceSchema,
  originalText: z.string(),
  floor: openEnum(INBOX_ITEM_FLOOR_VALUES, 'irreversible').nullable(),
  blocked: z.boolean(),
  informational: z.boolean(),
  holdKey: z.string(),
  directNotice: directNoticeSchema.nullable(),
  origin: inboxItemOriginSchema.optional(),
  title: z.string().optional(),
  answerOptions: z.array(inboxItemAnswerOptionSchema).optional(),
  command: z.string().optional(),
  context: z.string().optional(),
  permissionWarning: z.string().optional(),
  commandClipped: z.boolean().optional(),
  review: z
    .looseObject({
      pluginKey: z.string(),
      projectKey: z.string(),
      recordId: z.string().nullable()
    })
    .optional(),
  occurredAt: z.number().optional()
}

export const inboxItemInputSchema: z.ZodType<InboxItemInput, unknown> =
  z.looseObject(inboxItemInputShape)

/** Spread this to add fields; intersecting `inboxItemSchema` throws on any value it degrades. */
export const inboxItemShape = {
  ...inboxItemInputShape,
  id: z.string(),
  hostId: z.string(),
  remoteItemId: z.string().nullable(),
  summary: z.string().nullable(),
  deadlineAt: z.number(),
  state: openEnum(INBOX_ITEM_STATE_VALUES, 'held'),
  batchId: z.string().nullable(),
  settledBy: z.looseObject({ ruleId: z.string(), actions: z.array(z.string()) }).nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  resolution: needsYouResolutionSchema.nullish()
}

export const inboxItemSchema: z.ZodType<InboxItem, unknown> = z.looseObject(inboxItemShape)

export const avatarLogEntrySchema: z.ZodType<AvatarLogEntry, unknown> = z.looseObject({
  seq: z.number().int(),
  id: z.string(),
  at: z.number(),
  kind: openEnum(AVATAR_LOG_KIND_VALUES, 'action'),
  target: avatarTargetSchema.nullable(),
  body: z.record(z.string(), z.unknown())
})

export const avatarCheckSchema: z.ZodType<AvatarCheck, unknown> = z.looseObject({
  id: z.string(),
  sessionId: z.string(),
  turnId: z.string(),
  verb: z.string(),
  target: avatarTargetSchema.nullable(),
  facts: z.looseObject({ label: z.string(), state: z.string(), detail: z.string().optional() }),
  at: z.number()
})

export const screenContextSchema: z.ZodType<ScreenContext, unknown> = z.looseObject({
  windowId: z.string(),
  label: z.string(),
  view: z.string(),
  worktreeId: z.string().nullable(),
  hostId: z.string().nullable(),
  tab: z.looseObject({ type: z.string(), id: z.string() }).nullable(),
  file: z.looseObject({ relativePath: z.string(), mode: z.string() }).nullable()
})

export const avatarBatchRecordSchema: z.ZodType<AvatarBatchRecord, unknown> = z.looseObject({
  batchId: z.string(),
  state: openEnum(AVATAR_BATCH_STATE_VALUES, 'sending'),
  itemIds: z.array(z.string()),
  createdAt: z.number(),
  sentAt: z.number().nullable()
})
