import { z } from 'zod'
import { projectScope } from './project-catalog'

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const handle = z.string().min(1).max(256)

/** How an agent starts: where it runs, and what it may do before it asks. */
const sessionStart = z.strictObject({
  surface: z.enum(['chat', 'terminal']),
  /** `own-settings` when the host can't tell which of the others its setup amounts to. */
  permissionMode: z.enum(['plan', 'ask', 'accept-edits', 'auto', 'full-access', 'own-settings'])
})

export const sessionLaunchParams = z
  .strictObject({
    operationId: token,
    projectKey: projectScope,
    workspaceId: handle,
    hostId: handle.optional(),
    agent: z.string().min(1).max(64),
    model: z.string().min(1).max(128).nullable().optional(),
    effort: z.string().min(1).max(64).nullable().optional(),
    title: z.string().min(1).max(200).optional(),
    systemPrompt: z.string().max(65_536).optional(),
    prompt: z.string().max(65_536).optional(),
    continueSessionId: handle.nullable().optional(),
    interactive: z.boolean().optional(),
    leaseId: token.optional(),
    /** What a person approved. A new launch is refused when the agent would now start otherwise. */
    reviewed: sessionStart.optional()
  })
  .refine(({ interactive, reviewed }) => !interactive || reviewed?.surface !== 'chat', {
    message: 'An interactive session runs in a terminal',
    path: ['reviewed', 'surface']
  })

export const sessionLaunchResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('started'),
    sessionId: handle,
    surface: z.enum(['chat', 'terminal']),
    agent: z.string().min(1).max(64),
    model: z.string().nullable(),
    startedAt: z.string().min(1),
    /** The agent runs but never received its prompt. Absent when it was delivered. */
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
      'launch_failed'
    ]),
    reason: z.string().min(1).max(1000)
  })
])

export const sessionStopParams = z.strictObject({
  operationId: token,
  projectKey: projectScope,
  sessionId: handle
})

export const sessionStopResult = z.strictObject({
  status: z.enum(['stopped', 'not_found'])
})

export const sessionInspectParams = z.strictObject({
  projectKey: projectScope,
  sessionId: handle
})

export const sessionToolCallSummary = z.strictObject({
  name: z.string().min(1).max(200),
  state: z.enum(['running', 'completed', 'failed']),
  callId: handle.optional(),
  exitCode: z.number().int().nullable().optional(),
  /** Failed calls only: a stable signature of the failure, never raw output. */
  signature: z.string().min(1).max(512).optional()
})

export const sessionInspectResult = z.strictObject({
  found: z.boolean(),
  state: z.enum(['active', 'idle', 'waiting', 'ended', 'missing']),
  workspaceId: handle.nullable(),
  hostId: handle.nullable(),
  waitingReason: z.string().max(500).nullable(),
  asleep: z.literal(true).optional(),
  /** Only when the host can name it: ISO time of the newest journal activity. */
  lastActivityAt: z.string().min(1).nullable().optional(),
  /** Only when known: whether any turn finished. Null when it cannot be told. */
  hasCompletedTurn: z.boolean().nullable().optional(),
  /** Only when known: the running turn, else the newest turn. Null when there is none. */
  turnId: handle.nullable().optional(),
  /** Only for chats: the newest turn's tool calls, minimal and signature-only on failure. */
  toolCalls: z.array(sessionToolCallSummary).max(50).optional()
})

export const sessionCancelTurnParams = z.strictObject({
  operationId: token,
  projectKey: projectScope,
  sessionId: handle,
  /** Fence: cancel only while this turn is current. Absent cancels whatever is in flight. */
  turnId: handle.optional()
})

export const sessionCancelTurnResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('cancelled'),
    /** The turn that was cancelled. Null when the host cannot name it (terminals). */
    turnId: handle.nullable()
  }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum(['not_found', 'not_active', 'turn_mismatch', 'scope_denied', 'cancel_failed']),
    reason: z.string().min(1).max(1000)
  })
])

export const sessionSetTitleParams = z.strictObject({
  projectKey: projectScope,
  sessionId: handle,
  title: z.string().min(1).max(200)
})

export const sessionSetTitleResult = z.strictObject({ ok: z.literal(true) })

export const sessionAgentsParams = z.strictObject({
  projectKey: projectScope,
  workspaceId: handle.optional(),
  /**
   * Opt-in richer catalog: each agent's default model, structured-chat support and loadable
   * skills, plus the top-level skill names. Absent on older hosts, which reject the field, so
   * a caller that needs it retries without it and reads the legacy result only.
   */
  details: z.literal(true).optional()
})

export const sessionAgentsResult = z.strictObject({
  agents: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(200),
        isDefault: z.boolean(),
        /** Only for plugins that require sessions.reviewedStart. */
        starts: z.array(sessionStart).max(3).optional(),
        /** Only with `details`. The model this agent starts with by the owner's settings. */
        defaultModel: z.string().min(1).max(128).nullable().optional(),
        /** Only with `details`. Whether this host can open a structured chat for it here. */
        isStructuredNativeChat: z.boolean().optional(),
        /** Only with `details`. Skill names this agent can load here, sorted. */
        skills: z.array(z.string().min(1).max(512)).max(4096).optional()
      })
    )
    .max(100),
  /** Only with `details`. Every skill name on this host for the workspace, sorted. */
  skills: z.array(z.string().min(1).max(512)).max(4096).optional()
})

export const sessionListParams = z.strictObject({ projectKey: projectScope })

export const sessionListResult = z.strictObject({
  sessions: z
    .array(
      z.strictObject({
        sessionId: handle,
        workspaceId: handle,
        workspaceName: z.string().max(300),
        agent: z.string().max(64).nullable(),
        title: z.string().max(300),
        state: z.enum(['active', 'idle', 'waiting']),
        /** Why the session cannot take a prompt now, or null when it can. */
        unavailable: z.string().max(500).nullable()
      })
    )
    .max(200)
})

export const sessionSendParams = z.strictObject({
  operationId: token,
  projectKey: projectScope,
  sessionId: handle,
  prompt: z.string().min(1).max(65_536)
})

export const sessionSendResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('sent') }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum(['not_found', 'not_ready', 'peer_offline', 'send_failed']),
    reason: z.string().min(1).max(1000)
  })
])

export const sessionReceiptParams = z.strictObject({ projectKey: projectScope, operationId: token })

export const sessionReceiptResult = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('missing') }),
  z.strictObject({ state: z.literal('pending') }),
  z.strictObject({ state: z.literal('unknown') }),
  /** The host closed the agent again because the plugin lost access while it started. */
  z.strictObject({ state: z.literal('stopped') }),
  z.strictObject({
    state: z.literal('started'),
    sessionId: handle,
    surface: z.enum(['chat', 'terminal']),
    /** Null when the host stopped before it recorded which agent it was. */
    agent: z.string().min(1).max(64).nullable(),
    startedAt: z.string().min(1),
    prompt: z.enum(['sent', 'missed', 'unconfirmed'])
  })
])

export const sessionDraftLoopParams = z.strictObject({
  operationId: token,
  projectKey: projectScope,
  workspaceId: handle,
  name: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(32_768)
})

export const sessionDraftLoopResult = z.strictObject({ result: z.enum(['opened', 'unavailable']) })

export const sessionLoopStartParams = z.strictObject({
  operationId: token,
  projectKey: projectScope,
  withdraw: z.literal(true).optional()
})

export const sessionLoopStartResult = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('missing') }),
  z.strictObject({ state: z.literal('draft') }),
  z.strictObject({ state: z.literal('pending') }),
  z.strictObject({ state: z.literal('unknown') }),
  z.strictObject({ state: z.literal('started'), loopId: handle, name: z.string().min(1) })
])

export type SessionStart = z.infer<typeof sessionStart>
export type SessionLaunchParams = z.infer<typeof sessionLaunchParams>
export type SessionLaunchResult = z.infer<typeof sessionLaunchResult>
export type SessionStopParams = z.infer<typeof sessionStopParams>
export type SessionStopResult = z.infer<typeof sessionStopResult>
export type SessionInspectParams = z.infer<typeof sessionInspectParams>
export type SessionInspectResult = z.infer<typeof sessionInspectResult>
export type SessionToolCallSummary = z.infer<typeof sessionToolCallSummary>
export type SessionCancelTurnParams = z.infer<typeof sessionCancelTurnParams>
export type SessionCancelTurnResult = z.infer<typeof sessionCancelTurnResult>
export type SessionSetTitleParams = z.infer<typeof sessionSetTitleParams>
export type SessionSetTitleResult = z.infer<typeof sessionSetTitleResult>
export type SessionAgentsParams = z.infer<typeof sessionAgentsParams>
export type SessionAgentsResult = z.infer<typeof sessionAgentsResult>
export type SessionListParams = z.infer<typeof sessionListParams>
export type SessionListResult = z.infer<typeof sessionListResult>
export type SessionSendParams = z.infer<typeof sessionSendParams>
export type SessionSendResult = z.infer<typeof sessionSendResult>
export type SessionReceiptResult = z.infer<typeof sessionReceiptResult>
export type SessionDraftLoopParams = z.infer<typeof sessionDraftLoopParams>
export type SessionDraftLoopResult = z.infer<typeof sessionDraftLoopResult>
export type SessionLoopStartResult = z.infer<typeof sessionLoopStartResult>
