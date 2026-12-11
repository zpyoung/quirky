import { z } from 'zod'
import type { StandingRule } from '../fork-workstreams/workstream-decision-types'
import { avatarRuleSchema, avatarTrackedWorkSchema, ruleScopeSchema } from '../avatar/avatar-schema'
import type { AvatarVisibleRule } from '../avatar/avatar-visible-rules'
import {
  AVATAR_COVERABLE_KIND_VALUES,
  AVATAR_LOG_READ_LIMIT_MAX,
  HOLD_RELEASE_OUTCOME_VALUES,
  type AvatarCheck,
  type AvatarLogEntry,
  type AvatarRule,
  type AvatarSessionState,
  type InboxItem
} from '../avatar/avatar-types'

const NonEmpty = z.string().trim().min(1)
const Empty = z.object({}).strict()

export const AvatarStateParams = Empty
/** One UTC week, starting Monday: items the avatar passed to you and items it settled for you. */
export type AvatarPassThroughWeek = {
  weekStart: string
  passed: number
  settled: number
  /** `passed / (passed + settled)`, or null when both are 0. */
  share: number | null
}

/** The share over the two complete weeks before the first start of a build that measures it. */
export type AvatarPassThroughBaseline = {
  weeks: number
  passed: number
  settled: number
  share: number | null
  recordedAt: number
}

export type AvatarStateResult = {
  session: AvatarSessionState
  needsYou: number
  items: InboxItem[]
  /** Absent from older hosts. */
  passThrough?: { weekly: AvatarPassThroughWeek[]; baseline: AvatarPassThroughBaseline | null }
}

export const AvatarThreadParams = Empty
export type AvatarThreadResult = { sessionId: string; tabId: string; worktreeId: string }

export const AvatarRulesParams = Empty
export type AvatarRulesResult = {
  rules: AvatarRule[]
  workstreamRules: { workstreamId: string; rules: StandingRule[] }[]
  /** Both lists merged as the avatar sees them; absent from older hosts. */
  visible?: AvatarVisibleRule[]
  /** Display only, from the runtime that served these rules. Older hosts omit it. */
  projectScopeNames?: Readonly<Record<string, string>>
}

export const AvatarLogParams = z
  .object({
    since: z.number().finite().nonnegative().optional(),
    limit: z.number().int().min(1).max(AVATAR_LOG_READ_LIMIT_MAX).optional()
  })
  .strict()
export type AvatarLogResult = { entries: AvatarLogEntry[] }

export const AvatarCheckGetParams = z.object({ checkId: NonEmpty }).strict()
export type AvatarCheckGetResult = { check: AvatarCheck | null }

const answerFields = {
  itemId: NonEmpty,
  optionId: NonEmpty.optional(),
  text: z.string().min(1).optional()
}

export const AvatarAnswerParams = z.object(answerFields).strict()
export type AvatarAnswerResult = { item: InboxItem }

export const AvatarReopenParams = z.object(answerFields).strict()
export type AvatarReopenResult = { item: InboxItem }

/** `scope` and `coversKinds` may only narrow; a judgment proposal with coverage needs an explicit list. */
export const AvatarRuleConfirmParams = z
  .object({
    ruleId: NonEmpty,
    scope: ruleScopeSchema.optional(),
    coversKinds: z
      .array(z.enum(AVATAR_COVERABLE_KIND_VALUES))
      .max(AVATAR_COVERABLE_KIND_VALUES.length)
      .optional()
  })
  .strict()
export type AvatarRuleConfirmResult = { rule: AvatarRule }

export const AvatarRuleRemoveParams = z.object({ ruleId: NonEmpty }).strict()
export type AvatarRuleRemoveResult = void

export const AvatarSetEnabledParams = z.object({ enabled: z.boolean() }).strict()
export type AvatarSetEnabledResult = void

/** `ttlMs` above `AVATAR_PRESENCE_TTL_MS` is accepted and clamped by the server, never refused; 0 ends the lease. */
export const AvatarInboxPresenceParams = z
  .object({
    avatarHostId: NonEmpty,
    ttlMs: z.number().int().nonnegative(),
    trackedWork: z.array(avatarTrackedWorkSchema).optional()
  })
  .strict()
export type AvatarInboxPresenceResult = { held: number }

export const AvatarInboxSubscribeParams = z
  .object({
    after: NonEmpty.optional(),
    liaisonRules: z.literal(true).optional()
  })
  .strict()

export const AvatarLiaisonRulesRequestSchema = z.looseObject({
  kind: z.literal('liaison-rules'),
  requestId: z.uuid(),
  workstreamId: NonEmpty,
  precedentId: NonEmpty.optional()
})
export type AvatarLiaisonRulesRequest = z.infer<typeof AvatarLiaisonRulesRequestSchema>

export const AvatarInboxAnswerLiaisonRulesParams = z
  .object({
    requestId: z.uuid(),
    rules: z.array(avatarRuleSchema)
  })
  .strict()
export type AvatarInboxSubscribeEvent =
  | { kind: 'ready'; cursor: string }
  | { kind: 'item'; item: InboxItem; cursor: string }
  | { kind: 'gap' }
  | AvatarLiaisonRulesRequest

export const AvatarInboxReleaseParams = z
  .object({
    itemIds: z.array(NonEmpty).min(1),
    outcome: z.enum(HOLD_RELEASE_OUTCOME_VALUES)
  })
  .strict()
/** Each item's state after the release, so the avatar host can drop items already delivered directly. */
export type AvatarInboxReleaseResult = {
  items: { itemId: string; state: InboxItem['state'] | null }[]
}

/** Wire error codes of `avatar.*` and `avatarInbox.*`. */
export const AVATAR_RPC_ERROR_CODES = [
  'caller_not_allowed',
  'item_not_found',
  'item_state',
  'item_answer_on_source',
  'rule_not_found',
  'rule_scope',
  'avatar_cannot_settle',
  'avatar_disabled',
  'no_eligible_engine'
] as const
export type AvatarRpcErrorCode = (typeof AVATAR_RPC_ERROR_CODES)[number]
