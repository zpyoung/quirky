// A chat's pinned context: what a person keeps in front of the model, and what the inspector says
// about it. The host that runs the chat owns all of it.

import { z } from 'zod'

/** In order of precedence. The system prompt and the project's own instructions rank above all. */
export const CHAT_CONTEXT_SECTIONS = ['project', 'goal', 'working', 'evidence', 'history'] as const
export type ChatContextSection = (typeof CHAT_CONTEXT_SECTIONS)[number]

/** What a pin may be; a goal and history aren't pins. */
export const CHAT_CONTEXT_PIN_SECTIONS = ['project', 'working', 'evidence'] as const

/** `objective` lasts as long as the chat's goal; a fork gets a copy of its own. */
export const CHAT_CONTEXT_SCOPES = ['workspace', 'objective', 'chat'] as const
export type ChatContextScope = (typeof CHAT_CONTEXT_SCOPES)[number]

export const CHAT_CONTEXT_LIMITS = {
  textBytes: 4_000,
  /** All pins of one scope together, as they are sent. With a goal, all three scopes still fit in
   *  one message to the agent. */
  scopeBytes: 10_000,
  /** In one request. */
  entries: 400,
  sourceLabel: 200,
  sourceUrl: 2_000
} as const

/** Where an entry comes from; `url` is a link a person can open. */
export const chatContextSourceSchema = z
  .object({
    label: z.string().trim().min(1).max(CHAT_CONTEXT_LIMITS.sourceLabel),
    url: z
      .url({ protocol: /^https?$/ })
      .max(CHAT_CONTEXT_LIMITS.sourceUrl)
      .optional()
  })
  .strict()
export type ChatContextSource = z.infer<typeof chatContextSourceSchema>

/** Written into the text as it stands, so it holds nothing that needs escaping there. */
const id = z.string().regex(/^[\w.:@/-]{1,128}$/)
const text = z.string().trim().min(1).max(CHAT_CONTEXT_LIMITS.textBytes)

/** `id` is the client's and is used once, so a change sent twice is made once, however late the
 *  second comes. `revision` is the one the person saw: a pin that changed since is left alone. */
export const chatContextChangeSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('pin'),
      id,
      scope: z.enum(CHAT_CONTEXT_SCOPES),
      section: z.enum(CHAT_CONTEXT_PIN_SECTIONS),
      text,
      required: z.boolean(),
      source: chatContextSourceSchema.optional()
    })
    .strict(),
  /** New text for a pin, or a person's yes to a suggestion. */
  z
    .object({
      kind: z.literal('revise'),
      id,
      revision: z.string().max(64),
      text,
      required: z.boolean()
    })
    .strict(),
  z.object({ kind: z.literal('unpin'), id, revision: z.string().max(64) }).strict(),
  /** Replaces the chat's goal and its acceptance criteria; null leaves it with none. */
  z.object({ kind: z.literal('goal'), id, text: text.nullable() }).strict()
])
export type ChatContextChange = z.infer<typeof chatContextChangeSchema>

/** What Project Resources decided about one resource for one task. `human-only` is what a resource
 *  is until someone decides otherwise. */
export const CONTEXT_RESOURCE_POLICIES = [
  'required',
  'on-demand',
  'reference',
  'evidence',
  'human-only'
] as const
export type ContextResource = {
  /** Shaped like a pin's id. */
  id: string
  title: string
  source: ChatContextSource
  taskScope: string
  policy: (typeof CONTEXT_RESOURCE_POLICIES)[number]
  /** The revision a person selected; for `evidence`, the frozen one they approved. */
  revision: string
  /** The selected content; an on-demand resource has only its `handle`. */
  text?: string
  handle?: string
}

export type ChatContextReason =
  | 'required'
  | 'fits'
  | 'handle-only'
  | 'over-budget'
  /** A required resource that would keep everything else from the agent. */
  | 'too-large'
  | 'duplicate'
  | 'suggested'
  | 'superseded'
  | 'human-only'

/** Every token count is an estimate: nothing here runs a model's own tokenizer. */
export type ChatContextEntry = {
  id: string
  section: ChatContextSection
  scope: ChatContextScope | 'resource'
  author: 'user' | 'agent' | 'resource'
  text: string
  revision: string
  required: boolean
  source?: ChatContextSource
  policy?: ContextResource['policy']
  taskScope?: string
  estimatedTokens: number
  /** Whether the next request will hold it. */
  included: boolean
  reason: ChatContextReason
  /** How often the last request held this revision; null before one was checked. */
  sent: number | null
}

export type ChatContextBudget = {
  windowTokens: number | null
  /** What pinned text may take once room is kept for the work itself. */
  limitTokens: number
  implementationTokens: number | null
  verificationTokens: number | null
  conversationTokens: number | null
  requiredTokens: number
  usedTokens: number
  /** `required`: the required entries alone are over the limit, and are sent all the same.
   *  `too-large`: a required resource can't be sent at all. */
  overflow: 'none' | 'optional' | 'required' | 'too-large'
}

const tokens = z.number().int().nonnegative()
const digest = z.string().regex(/^[0-9a-f]{64}$/)

/** One model request as Pi was about to send it. Names, counts and a digest, never contents. */
export const contextRequestReportSchema = z.object({
  at: z.number().int().positive(),
  /** SHA-256 of the pinned text found in the request, and how often it was there. */
  digest: digest.nullable(),
  copies: tokens,
  /** Quirky couldn't be asked, so the text of an earlier request was used. */
  stale: z.boolean(),
  windowTokens: tokens.nullable(),
  conversationTokens: tokens.nullable(),
  entries: z
    .array(z.object({ id, revision: z.string().max(64), count: tokens }))
    .max(CHAT_CONTEXT_LIMITS.entries),
  /** Null for a part that couldn't be told apart in this provider's format. */
  parts: z.object({
    system: tokens.nullable(),
    tools: tokens.nullable(),
    conversation: tokens.nullable(),
    pinned: tokens
  }),
  tools: tokens.nullable(),
  projectFiles: z.array(z.object({ name: z.string().max(400), tokens, sent: z.boolean() })).max(64)
})
export type ContextRequestReport = z.infer<typeof contextRequestReportSchema>

/** Whether this chat's agent takes pinned context, and why not. */
export type ChatContextStanding =
  | { state: 'on' }
  /** The module is on, and the chat isn't running. */
  | { state: 'waiting' }
  | {
      state: 'off'
      reason: 'turned-off' | 'not-tested' | 'does-not-work' | 'not-running'
      /** The build, for a reason that is about it. */
      build?: string
    }
  | { state: 'unsupported' }

export type ChatContextInspection = {
  standing: ChatContextStanding
  goal: { id: string; text: string; revision: string } | null
  entries: ChatContextEntry[]
  budget: ChatContextBudget
  /** SHA-256 of the text the next request will hold; null when it will hold none. */
  nextDigest: string | null
  /** What the last checked request held; null when none was checked. */
  lastRequest: ContextRequestReport | null
}

export type ChatContextRefusal =
  | 'changed'
  | 'looks-like-credential'
  | 'too-long'
  | 'scope-full'
  | 'no-goal'
  | 'unavailable'

export type ChatContextChangeResult =
  | { ok: true; context: ChatContextInspection }
  | { ok: false; reason: ChatContextRefusal }
