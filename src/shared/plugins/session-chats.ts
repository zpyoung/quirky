import { z } from 'zod'
import { agentUsageQualitySchema } from './agent-usage'
import { projectScope } from './project-catalog'
import { sessionAccessSchema, sessionIsolationSchema } from './session-access'
import { sessionLimitsSchema, sessionLimitStateSchema } from './session-limits'
import { sessionLaunchParams } from './session-operations'

const handle = z.string().min(1).max(256)

const {
  interactive: _interactive,
  continueSessionId: _continueSessionId,
  reviewed: _reviewed,
  ...launchParams
} = sessionLaunchParams.shape

export const sessionStartChatParams = z.strictObject({
  ...launchParams,
  prompt: z.string().min(1).max(65_536),
  limits: sessionLimitsSchema.optional(),
  isolation: sessionIsolationSchema.optional(),
  /** Runs isolated also without `isolation`. */
  access: sessionAccessSchema.optional()
})

export const sessionStartChatResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('started'),
    sessionId: handle,
    agent: z.string().min(1).max(64),
    model: z.string().nullable(),
    startedAt: z.string().min(1),
    /** The agent never received its prompt. Absent when it was delivered or still waits to be. */
    promptDelivered: z.literal(false).optional()
  }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum([
      'workspace_not_found',
      'lease_denied',
      'worker_cap_reached',
      'peer_offline',
      'agent_unavailable',
      'scope_denied',
      'launch_failed',
      'chat_unsupported',
      'limit_unsupported',
      'model_unpriced',
      'access_unsupported',
      'operation_reused'
    ]),
    reason: z.string().min(1).max(1000)
  })
])

export const sessionReadChatParams = z.strictObject({
  projectKey: projectScope,
  sessionId: handle
})

const turnOutcomes = ['completed', 'failed', 'interrupted', 'unknown'] as const

const turnFields = {
  /** The `startChat` or `continueChat` call whose message it answers. Null for anyone else's. */
  operationId: z.string().nullable(),
  /** Null while it runs, or when its end was not recorded. */
  finishedAt: z.string().nullable(),
  /** The model the agent named in its own replies. Null when it named none. */
  model: z.string().nullable()
}

export const sessionReadChatResult = z.discriminatedUnion('found', [
  z.strictObject({ found: z.literal(false) }),
  z.strictObject({
    found: z.literal(true),
    /** `working` covers work the agent left running. `unverifiable` never means it ended. */
    state: z.enum(['starting', 'working', 'waiting', 'idle', 'ended', 'unverifiable']),
    /** True only with proof that the process is gone. A hidden tab is no proof. */
    agentEnded: z.boolean(),
    startedAt: z.string(),
    endedAt: z.string().nullable(),
    /** The model the chat is set to, which its agent has not confirmed. */
    model: z.string().nullable(),
    /** The mode the person chose, or `agent-default` for an agent whose chats offer none. */
    permissionMode: z.string(),
    cost: z.strictObject({
      micros: z.number().int().nonnegative().nullable(),
      currency: z.literal('USD').nullable(),
      quality: agentUsageQualitySchema,
      /** False while a turn runs or its cost may be missing. */
      isComplete: z.boolean()
    }),
    /** Null for a chat started without limits. */
    limits: sessionLimitStateSchema.nullable(),
    /** Why Quirky closed the chat for good: its agent had other tools than `access` allows. */
    refusal: z
      .strictObject({
        code: z.literal('access_unsupported'),
        reason: z.string().min(1).max(1000)
      })
      .optional(),
    /** Null before the agent begins its first turn. `unknown` never means it worked. */
    newestTurn: z
      .strictObject({ ...turnFields, outcome: z.enum(['running', ...turnOutcomes]) })
      .nullable(),
    /** The plugin's newest message, when it never reached the agent. */
    undelivered: z
      .strictObject({ operationId: z.string(), reason: z.string().min(1).max(1000) })
      .nullable(),
    /** Something besides the plugin's first prompt and `continueChat` messages was sent. */
    hasOtherMessages: z.boolean()
  })
])

export const MAX_CHAT_REPLY_BYTES = 262_144

export const sessionReadReplyParams = sessionReadChatParams

export const sessionReadReplyResult = z.discriminatedUnion('found', [
  z.strictObject({ found: z.literal(false) }),
  z.strictObject({
    found: z.literal(true),
    /** Null while the agent works, when its newest turn wrote nothing, or for a chat with a `refusal`. */
    reply: z
      .strictObject({
        ...turnFields,
        text: z.string().min(1),
        /** False when `text` was cut, or its turn failed or was interrupted. */
        isComplete: z.boolean(),
        outcome: z.enum(turnOutcomes)
      })
      .nullable()
  })
])

export type SessionStartChatParams = z.infer<typeof sessionStartChatParams>
export type SessionStartChatResult = z.infer<typeof sessionStartChatResult>
export type SessionReadChatParams = z.infer<typeof sessionReadChatParams>
export type SessionReadChatResult = z.infer<typeof sessionReadChatResult>
export type SessionReadReplyResult = z.infer<typeof sessionReadReplyResult>
