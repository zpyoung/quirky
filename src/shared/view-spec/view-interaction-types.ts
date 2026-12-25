import type { ViewValidationError } from './view-spec-types'

/** Opt-in replies to a view: what a producer declares, what a client sends and what the host keeps. */

export const VIEW_INTERACTION_VERSION = 1
/** `action`: the user picks one button. `form`: the user fills fields, then presses one submit button. */
export const VIEW_DECISION_MODES = ['action', 'form'] as const
export type ViewDecisionMode = (typeof VIEW_DECISION_MODES)[number]

export const MAX_VIEW_INTERACTION_TEXT_BYTES = 4 * 1024
export const MAX_VIEW_REPLY_FIELDS = 20
/** UTF-8 bytes of the submitted values as JSON. */
export const MAX_VIEW_REPLY_BYTES = 64 * 1024

/** Without this on its spec a view is passive: its buttons and fields never answer. */
export type ViewInteraction = {
  version: typeof VIEW_INTERACTION_VERSION
  mode: ViewDecisionMode
  /** The decision in plain text, for a reader that cannot show the controls. */
  text: string
}

export type ViewReplyValue = string | string[] | number | boolean
/** Answers keyed by field id. */
export type ViewReplyValues = Record<string, ViewReplyValue>

/** One client's unsent edits. Never sent, stored or shown elsewhere until a submit makes a reply. */
export type ViewReplyDraft = { viewVersion: number; values: ViewReplyValues }

/** What a client submits, beside the mutation envelope. It carries ids and values, never labels. */
export type ViewReply = {
  viewId: string
  expectedVersion: number
  actionId: string
  values: ViewReplyValues
}

export type ViewReplyField = {
  id: string
  question: string
  value: ViewReplyValue
  /** The chosen options' labels, for select and multiselect. */
  optionLabels?: string[]
}

/** A checked reply with the wording the user saw, resolved from the stored tree. */
export type ResolvedViewReply = {
  actionId: string
  actionLabel: string
  /** In the order the form shows them; an unanswered optional field is absent. */
  fields: ViewReplyField[]
}

export type AcceptedViewReply = ResolvedViewReply & {
  viewVersion: number
  /** The chat message that carries the answer to the agent; the operation that accepted it. */
  messageId: string
}

/** Where an accepted answer's message stands. The answer stays accepted in every one of them.
 *  `failed`: it needs an explicit send; `canceled`: its queued card was deleted. */
export const VIEW_REPLY_DELIVERIES = [
  'queued',
  'sending',
  'sent',
  'failed',
  'canceled',
  'unconfirmed'
] as const
export type ViewReplyDelivery = (typeof VIEW_REPLY_DELIVERIES)[number]

/** The interaction as the journal keeps it, beside the spec so older readers still read the spec. */
export type StoredViewInteraction = ViewInteraction & { reply?: AcceptedViewReply }

export type ViewInteractionState =
  | { status: 'available'; version: number }
  | { status: 'answered'; reply: AcceptedViewReply }
  | { status: 'closed' }

/** `superseded`: the chat moved to another agent, or was cleared, since the view was shown.
 *  `operation-unknown`: ask again with the same operation id; never submit it as a new one.
 *  `unrecognized` is how a client reads a reason from a newer host. */
export const VIEW_REPLY_REFUSAL_REASONS = [
  'unsupported',
  'session-refused',
  'not-found',
  'not-interactive',
  'spec-unavailable',
  'stale-version',
  'answered',
  'closed',
  'superseded',
  'unknown-action',
  'invalid-values',
  'operation-conflict',
  'operation-unknown',
  'unrecognized'
] as const
export type ViewReplyRefusalReason = (typeof VIEW_REPLY_REFUSAL_REASONS)[number]

/** `replayed`: this operation id had already run, and this is the answer it recorded. */
export type ViewReplyResult =
  | { ok: true; reply: AcceptedViewReply; delivery?: ViewReplyDelivery; replayed: boolean }
  | {
      ok: false
      reason: ViewReplyRefusalReason
      /** Set for `invalid-values`. Messages never repeat a submitted value. */
      errors?: ViewValidationError[]
      /** Set for `answered`: the one answer that was accepted. */
      reply?: AcceptedViewReply
      delivery?: ViewReplyDelivery
      /** Why the chat itself refused, in words a person can read. */
      message?: string
    }
