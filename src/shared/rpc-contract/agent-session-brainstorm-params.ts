// Params and results for `agentSession.brainstorm.*`. Not `.strict()`: a newer client may add a key
// an older host must still accept (docs/reference/remote-wire-compatibility.md, Rule 1).

import { z } from 'zod'
import { BRAINSTORM_STAGES } from '../agent-session-brainstorm/brainstorm-steps'
import { BrainstormAnswer } from '../agent-session-brainstorm/brainstorm-events'
import { Identifier, SessionId } from './structured-agent-session-identifiers'
import { MutationEnvelope } from './structured-agent-session-params'
import { openEnum } from '../zod-salvage'

export const BRAINSTORM_DRAFT_MAX_BYTES = 64 * 1024
export const BRAINSTORM_MOCK_READ_MAX_BYTES = 2 * 1024 * 1024
const MAX_PATH_LENGTH = 4096
const MAX_TEXT_LENGTH = 20_000
const MAX_BLOCK_ID_LENGTH = 512

const StageArm = z.enum(BRAINSTORM_STAGES)
const FilePath = z.string().min(1).max(MAX_PATH_LENGTH)
const StepId = Identifier('Invalid step id')
const Text = z.string().min(1).max(MAX_TEXT_LENGTH)

function draftFitsLimit(draft: unknown): boolean {
  try {
    return (
      new TextEncoder().encode(JSON.stringify(draft) ?? '').length <= BRAINSTORM_DRAFT_MAX_BYTES
    )
  } catch {
    return false
  }
}

// Agent side: session-caller-only. The CLI fills `envelope.sessionId` from QUIRKY_AGENT_SESSION_ID
// and the host refuses a caller that is not that session. File params are paths in the scratch dir.

export const AgentSessionBrainstormStepParams = z.object({
  envelope: MutationEnvelope,
  file: FilePath
})
export type AgentSessionBrainstormStepResult = { stepId: string }

export const AgentSessionBrainstormStatusParams = z.object({
  envelope: MutationEnvelope,
  text: z.string().max(MAX_TEXT_LENGTH).optional(),
  stage: StageArm.optional(),
  progress: z.string().max(MAX_TEXT_LENGTH).optional(),
  interruptible: z.boolean().optional(),
  clear: z.boolean().optional(),
  research: z.enum(['ran', 'skipped']).optional()
})
export type AgentSessionBrainstormStatusResult = { ok: true }

/** `file` holds a JSON array of `Decision`. */
export const AgentSessionBrainstormDecideParams = z.object({
  envelope: MutationEnvelope,
  file: FilePath
})
export type AgentSessionBrainstormDecideResult = { count: number }

export const AgentSessionBrainstormReplyParams = z.object({
  envelope: MutationEnvelope,
  threadId: Identifier('Invalid thread id'),
  text: Text,
  resolve: z.enum(['addressed', 'not-addressed']).optional()
})
export type AgentSessionBrainstormReplyResult = { ok: true }

export const AgentSessionBrainstormMockParams = z.object({
  envelope: MutationEnvelope,
  file: FilePath,
  version: z.number().int().positive(),
  screensFile: FilePath,
  changedFile: FilePath.optional()
})
export type AgentSessionBrainstormMockResult = { version: number }

/** `file` holds the spec as markdown. */
export const AgentSessionBrainstormSpecParams = z.object({
  envelope: MutationEnvelope,
  file: FilePath
})
export type AgentSessionBrainstormSpecResult = { path: string }

export const BRAINSTORM_REFUSAL_REASONS = [
  'already-active',
  'unwritable',
  'no-workspace',
  'invalid-step',
  'no-brainstorm',
  'step-open',
  'stale-step',
  'not-open',
  'bad-path'
] as const

/** What a refused brainstorm call carries. `reason` degrades to undefined for a reason a newer host
 *  adds; `error` and `field` come with `invalid-step` so the agent can fix the step. */
export const BrainstormRefusal = z.object({
  reason: openEnum(BRAINSTORM_REFUSAL_REASONS, undefined),
  error: z.string().optional(),
  field: z.string().optional()
})
export type BrainstormRefusal = z.infer<typeof BrainstormRefusal>

// Client side: phone-allowed. Mutations carry the envelope, whose `sessionId` names the chat.

export const AgentSessionBrainstormStartParams = z.object({
  envelope: MutationEnvelope,
  idea: Text
})
export type AgentSessionBrainstormStartResult = { brainstormId: string }

export const AgentSessionBrainstormSubmitParams = z.object({
  envelope: MutationEnvelope,
  stepId: StepId,
  answer: BrainstormAnswer
})
export type AgentSessionBrainstormSubmitResult = { ok: true }

/** A draft is the owner's unsent answer; it never produces an agent turn. */
export const AgentSessionBrainstormDraftParams = z.object({
  envelope: MutationEnvelope,
  stepId: StepId,
  draft: z.unknown().refine(draftFitsLimit, 'Draft is larger than 64 KiB')
})
export type AgentSessionBrainstormDraftResult = { ok: true }

export const AgentSessionBrainstormCommentParams = z.object({
  envelope: MutationEnvelope,
  blockId: z.string().min(1).max(MAX_BLOCK_ID_LENGTH),
  text: Text,
  threadId: Identifier('Invalid thread id').optional()
})
export type AgentSessionBrainstormCommentResult = { threadId: string }

export const AgentSessionBrainstormChangeParams = z.object({
  envelope: MutationEnvelope,
  decisionId: Identifier('Invalid decision id'),
  to: z.string().max(MAX_TEXT_LENGTH).optional(),
  note: z.string().max(MAX_TEXT_LENGTH).optional()
})
export type AgentSessionBrainstormChangeResult = { ok: true }

export const AgentSessionBrainstormConfirmEditParams = z.object({
  envelope: MutationEnvelope,
  stepId: StepId,
  decision: z.enum(['confirm', 'cancel'])
})
export type AgentSessionBrainstormConfirmEditResult = { ok: true }

/** Continue without the rest of the open step's questions. */
export const AgentSessionBrainstormContinueParams = z.object({ envelope: MutationEnvelope })
export type AgentSessionBrainstormContinueResult = { ok: true }

export const AgentSessionBrainstormRemindParams = z.object({ envelope: MutationEnvelope })
export type AgentSessionBrainstormRemindResult = { ok: true }

/** `agent` resumes in a new chat with that agent; absent resumes in place. */
export const AgentSessionBrainstormResumeParams = z.object({
  envelope: MutationEnvelope,
  agent: Identifier('Invalid agent').optional()
})
/** The chat that now holds the brainstorm: a new one when `agent` was given. */
export type AgentSessionBrainstormResumeResult = { sessionId: string }

export const AgentSessionBrainstormReadMockParams = z.object({
  sessionId: SessionId,
  version: z.number().int().positive()
})
/** `html` is at most 2 MiB. `screens` is the inventory the agent registered with the mock. */
export type AgentSessionBrainstormReadMockResult = { html: string; screens: unknown }

export const AgentSessionBrainstormReadSpecParams = z.object({ sessionId: SessionId })
export type AgentSessionBrainstormReadSpecResult = { markdown: string; path: string }

export const AgentSessionBrainstormReadDraftParams = z.object({
  sessionId: SessionId,
  stepId: StepId
})
/** `draft` is null when the owner has saved none. */
export type AgentSessionBrainstormReadDraftResult = { draft: unknown }
