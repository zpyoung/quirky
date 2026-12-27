import { createHash } from 'node:crypto'
import { z } from 'zod'
import { agentVisibleFieldSchema } from './agent-policy'
import { labelSchema, purposeSchema, descriptionSchema } from './user-text'

/** A suggestion is reviewed against exactly this payload and these source revisions. */
export const SUGGESTION_VERSION = 1

/** One source the proposal was written against, in the order the reviewer sees. */
/** Local copy of the scoped-command id shape; importing it here cycles through project-stores. */
const id = z.string().min(1).max(100)

export const suggestionSourceSchema = z.strictObject({
  resourceId: id,
  /** The entry revision the reviewer was shown. */
  revision: z.int().positive(),
  /** The binding revision the reviewer was shown. */
  bindingRevision: z.int().positive(),
  /** Fields the proposing agent may be shown for this source. Absent means title and guidance. */
  fields: z.array(agentVisibleFieldSchema).max(2).optional()
})
export type SuggestionSource = z.infer<typeof suggestionSourceSchema>

/** One source's revisions as they stood immediately after acceptance retained it. */
export const acceptedSourceSchema = z.strictObject({
  resourceId: id,
  revision: z.int().positive(),
  bindingRevision: z.int().positive()
})
export type AcceptedSource = { resourceId: string; revision: number; bindingRevision: number }

/** What accepting retains. Guidance goes through the validated-knowledge workflow instead. */
export const suggestionRetainSchema = z.enum(['reference', 'guidance'])
export type SuggestionRetain = z.infer<typeof suggestionRetainSchema>

export const suggestionPayloadSchema = z.strictObject({
  /** One to eight ordered references. Order is part of what approval binds to. */
  sources: z.array(suggestionSourceSchema).min(1).max(8),
  purpose: purposeSchema,
  suggestedCollectionId: id.nullable(),
  rationale: descriptionSchema,
  retain: suggestionRetainSchema
})
export type SuggestionPayload = z.infer<typeof suggestionPayloadSchema>

export const suggestionAuthorSchema = z.strictObject({
  kind: z.enum(['agent', 'desktop']),
  name: labelSchema,
  /**
   * Authenticated role/source attribution, kept apart from `kind`: `kind` is the
   * tool-origin classification the strict review checks key on, while `via` says who
   * the authenticated principal actually was. Absent on drafts recorded before
   * attribution existed; readers infer the channel from `kind` for those.
   */
  via: z.enum(['desktop', 'local-runtime', 'verified-agent']).optional()
})
export type SuggestionAuthor = z.infer<typeof suggestionAuthorSchema>

export const suggestionStateSchema = z.enum([
  'pending',
  'accepted',
  'declined',
  'expired',
  'deleted'
])
export type SuggestionState = z.infer<typeof suggestionStateSchema>

export const agentSuggestionSchema = z.strictObject({
  version: z.literal(SUGGESTION_VERSION),
  id,
  projectKey: z.string().min(1),
  state: suggestionStateSchema,
  payload: suggestionPayloadSchema,
  /** Digest of the payload the reviewer was shown. Approval binds to it. */
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  author: suggestionAuthorSchema,
  expiresAt: z.int().nonnegative(),
  revision: z.int().positive(),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
  decidedAt: z.int().nonnegative().nullable(),
  decidedBy: z.string().min(1).nullable(),
  /** Resource IDs retained by accepting. Empty until then, and never agent access. */
  resultResourceIds: z.array(z.string()).max(20),
  /**
   * Post-acceptance source revisions, captured in the decision itself: accepting
   * guidance edits each source, and this record proves exactly that one edit while
   * the payload keeps the revisions the reviewer was originally shown. Absent until
   * acceptance, and on drafts accepted before this was recorded.
   */
  acceptedSources: z.array(acceptedSourceSchema).max(8).optional()
})
type SuggestionParse = typeof agentSuggestionSchema.parse
export type AgentSuggestion = SuggestionParse extends (input: never) => infer T ? T : never

export const digestOfSuggestionPayload = (payload: SuggestionPayload): string =>
  createHash('sha256')
    .update(JSON.stringify([SUGGESTION_VERSION, payload]))
    .digest('hex')

/** Repeats coalesce by project, sources with revisions, and purpose. */
export const coalesceKeyOf = (projectKey: string, payload: SuggestionPayload): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        projectKey,
        payload.sources,
        payload.purpose,
        payload.retain === 'guidance' ? 'guidance' : 'reference'
      ])
    )
    .digest('hex')

/** A pending suggestion past its expiry is expired, whatever the stored state says. */
export const effectiveSuggestionState = (
  suggestion: Pick<AgentSuggestion, 'state' | 'expiresAt'>,
  now: number
): SuggestionState =>
  suggestion.state === 'pending' && suggestion.expiresAt <= now ? 'expired' : suggestion.state

const DAY_MS = 24 * 60 * 60 * 1000
export const MAX_SUGGESTION_TTL_MS = 30 * DAY_MS
export const DEFAULT_SUGGESTION_TTL_MS = 14 * DAY_MS

/** Every field an agent handle may name when a proposal does not narrow it. */
export const ALL_AGENT_FIELDS: readonly ('title' | 'guidance')[] = ['title', 'guidance']
