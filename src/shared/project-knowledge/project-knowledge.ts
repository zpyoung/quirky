// What a project has learned that outlives one chat: decisions, invariants, known failures and the
// like. The host that runs the project's chats owns it, and it never leaves that host's project.

import { z } from 'zod'
import { chatContextSourceSchema, type ChatContextStanding } from '../chat-context/chat-context'

export const KNOWLEDGE_KINDS = [
  'decision',
  'invariant',
  'failure-mode',
  'guidance',
  'pattern',
  'preference'
] as const
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number]

/** What a check can show by failing before a change and passing after it. */
export const CHECKABLE_KNOWLEDGE_KINDS: readonly KnowledgeKind[] = [
  'invariant',
  'failure-mode',
  'pattern'
]

/** Why no check puts an entry in force by itself. */
export const KNOWLEDGE_CHECK_BARS = [
  'kind',
  'no-paths',
  'from-source',
  'replaces-approved'
] as const
export type KnowledgeCheckBar = (typeof KNOWLEDGE_CHECK_BARS)[number]

export const KNOWLEDGE_CONFIDENCES = ['low', 'medium', 'high'] as const
export type KnowledgeConfidence = (typeof KNOWLEDGE_CONFIDENCES)[number]

export const KNOWLEDGE_LIMITS = {
  textBytes: 1_200,
  /** Entries a project keeps, whatever became of them. */
  entries: 200,
  /** An agent stops short of that, so there is always room for a person's own. */
  agentEntries: 160,
  /** How many may wait for a person at once. */
  waiting: 40,
  scopePaths: 8,
  scopeSymbols: 16,
  conditions: 8,
  conflicts: 8,
  /** In one request. */
  selected: 8,
  selectedTokens: 1_200
} as const

/** Written into the text the model gets as it stands. The prefix tells it from a pin's. */
export const KNOWLEDGE_ID_PREFIX = 'kn_'
export const knowledgeIdSchema = z.string().regex(/^kn_[\w-]{8,120}$/)
const id = knowledgeIdSchema
const revision = z.number().int().positive()
const text = z.string().trim().min(1).max(KNOWLEDGE_LIMITS.textBytes)
const symbol = z.string().regex(/^[\p{L}_$#][\p{L}\p{N}_$#.:-]{1,127}$/u)

/** A file or folder inside the workspace, or a glob over them. */
const knowledgePathSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (path) =>
      !path.startsWith('/') &&
      !path.includes('\\') &&
      // oxlint-disable-next-line no-control-regex -- A path with a control character is no path people typed.
      !/[\u0000-\u001f]/.test(path) &&
      path.split('/').every((part) => part !== '..' && part !== '.' && part !== ''),
    'must be a path inside the workspace'
  )

export const knowledgeScopeSchema = z.strictObject({
  paths: z.array(knowledgePathSchema).max(KNOWLEDGE_LIMITS.scopePaths).default([]),
  symbols: z.array(symbol).max(KNOWLEDGE_LIMITS.scopeSymbols).default([])
})
export type KnowledgeScope = z.infer<typeof knowledgeScopeSchema>

/** When to stop trusting an entry. Each is about one file, and about the workspace that asks, so
 *  another branch judges for itself. The host refuses a folder or a glob, which it can't watch. */
const knowledgeConditionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('symbol-gone'), path: knowledgePathSchema, symbol }),
  z.strictObject({ kind: z.literal('file-changed'), path: knowledgePathSchema })
])
export type KnowledgeCondition = z.infer<typeof knowledgeConditionSchema>

/** Something this entry was taken from. `locator` stays the same while the content may change;
 *  `revision` and `digest` say which content it was. */
const knowledgeResourceSchema = z.strictObject({
  locator: z.string().trim().min(1).max(512),
  revision: z.string().trim().min(1).max(128),
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
    .default(null),
  provenance: chatContextSourceSchema
})
export type KnowledgeResource = z.infer<typeof knowledgeResourceSchema>

const content = {
  kind: z.enum(KNOWLEDGE_KINDS),
  text,
  scope: knowledgeScopeSchema,
  confidence: z.enum(KNOWLEDGE_CONFIDENCES)
}
const draft = {
  ...content,
  conditions: z.array(knowledgeConditionSchema).max(KNOWLEDGE_LIMITS.conditions).default([]),
  resource: knowledgeResourceSchema.optional(),
  /** The entry this one takes the place of once it is approved. */
  supersedes: id.optional()
}

/** What an agent asks to have remembered. `checkId` names a check of its chat that shows it. */
export const knowledgeProposalSchema = z.strictObject({
  ...draft,
  checkId: z.string().min(1).max(64).optional()
})
export type KnowledgeProposal = z.infer<typeof knowledgeProposalSchema>

/** What a person may do. `id` is the client's for a new entry and is used once; `revision` is the
 *  one the person saw. It goes up with every change to the entry, its source or what it goes
 *  against, so nobody decides about something they weren't shown. */
export const knowledgeChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('add'), id, entry: z.strictObject(draft) }),
  z.strictObject({ kind: z.literal('approve'), id, revision }),
  /** The person's own words, which are approved as they stand. */
  z.strictObject({ kind: z.literal('correct'), id, revision, entry: z.strictObject(content) }),
  z.strictObject({ kind: z.literal('reject'), id, revision }),
  /** It is still true, whatever put it in doubt. */
  z.strictObject({ kind: z.literal('confirm'), id, revision }),
  /** Removes the words everywhere Quirky keeps them for this entry, its history included. */
  z.strictObject({ kind: z.literal('delete'), id })
])
export type KnowledgeChange = z.infer<typeof knowledgeChangeSchema>

export type KnowledgeStatus = 'provisional' | 'active' | 'rejected' | 'superseded'

/** What became of a source since. `missing` is a removed bookmark, which says nothing about whether
 *  an approved entry is still right. */
const KNOWLEDGE_SOURCE_STATES = [
  'current',
  'changed',
  'stale',
  'revoked',
  'superseded',
  'missing'
] as const
export type KnowledgeSourceState = (typeof KNOWLEDGE_SOURCE_STATES)[number]

/** Why an entry that is otherwise in force is kept from the agent, in this workspace, now. */
export type KnowledgeHold =
  | { reason: 'symbol-gone'; path: string; symbol: string }
  | { reason: 'file-changed' | 'file-gone' | 'file-unreadable'; path: string }
  | { reason: 'check-failing'; checkId: string }
  | { reason: 'conflicts'; where: string; quote: string }
  | { reason: 'source'; state: KnowledgeSourceState }

export type KnowledgeEvidence = {
  checkId: string
  title: string
  /** Names of the runs behind it, as the chat's checklist gives them. */
  runs: string[]
  /** The commit, or the folder's contents, it passed on. */
  input: string | null
  at: number
}

export type KnowledgeEvent = {
  at: number
  by: 'person' | 'agent' | 'check' | 'source'
  what:
    | 'proposed'
    | 'added'
    | 'verified'
    | 'approved'
    | 'corrected'
    | 'rejected'
    | 'superseded'
    /** What replaced it was rejected or deleted, so it is as it was before that. */
    | 'restored'
    | 'confirmed'
    | 'conflict-reported'
    | 'source-changed'
  revision: number
  /** The words it replaced, or what was said about it. */
  detail?: string
}

/** What the next request of this chat does with an entry. */
export type KnowledgeUse =
  | 'sent-next'
  | 'over-budget'
  | 'not-relevant'
  | 'held'
  | 'waiting'
  | 'rejected'
  | 'superseded'
  /** The module, or pinned context, is off. */
  | 'off'

export type KnowledgeEntryView = {
  id: string
  revision: number
  kind: KnowledgeKind
  text: string
  scope: KnowledgeScope
  confidence: KnowledgeConfidence
  status: KnowledgeStatus
  /** What put it in force: a person's yes, or a check that failed before a change and passed after.
   *  The check says nothing about the words, which are the agent's. */
  basis: 'approved' | 'verified' | null
  origin: { by: 'person' | 'agent'; at: number; sessionId: string; sameWorkspace: boolean }
  evidence?: KnowledgeEvidence
  /** The check an agent named that hasn't shown it yet. */
  awaitingCheck?: string
  resource?: KnowledgeResource & { state: KnowledgeSourceState | 'not-checked' }
  conditions: KnowledgeCondition[]
  supersedes?: string
  supersededBy?: string
  holds: KnowledgeHold[]
  use: KnowledgeUse
  /** Which of its words, files and symbols matched this chat's work. */
  matched: string[]
  /** How often the last request held this revision; null before one was checked. */
  sent: number | null
}

const KNOWLEDGE_USE_ORDER: readonly KnowledgeUse[] = [
  'waiting',
  'held',
  'sent-next',
  'over-budget',
  'off',
  'not-relevant',
  'rejected',
  'superseded'
]

/** What a person has to decide comes first, then what the agent gets. */
export function inReviewOrder(entries: readonly KnowledgeEntryView[]): KnowledgeEntryView[] {
  return [
    ...KNOWLEDGE_USE_ORDER.flatMap((use) => entries.filter((entry) => entry.use === use)),
    // A newer host may know more uses than this.
    ...entries.filter(({ use }) => !KNOWLEDGE_USE_ORDER.includes(use))
  ]
}

export type ProjectKnowledgeInspection = {
  /** Null where the chat's workspace belongs to no project Quirky knows. */
  project: { kind: 'project' | 'folder'; name: string } | null
  standing: ChatContextStanding
  /** Pinned context is what carries knowledge into a request. */
  pinnedContext: ChatContextStanding
  entries: KnowledgeEntryView[]
  /** One entry's own past, oldest first, when it was asked for. */
  history?: { id: string; events: KnowledgeEvent[] }
}

export const KNOWLEDGE_REFUSALS = [
  'changed',
  'cannot-watch',
  'looks-like-credential',
  'looks-like-reasoning',
  'too-long',
  'full',
  'known',
  'rejected-before',
  'unknown-entry',
  'no-project',
  'unavailable'
] as const
export type KnowledgeRefusal = (typeof KNOWLEDGE_REFUSALS)[number]

export type KnowledgeChangeResult =
  | { ok: true; knowledge: ProjectKnowledgeInspection }
  | { ok: false; reason: KnowledgeRefusal }
