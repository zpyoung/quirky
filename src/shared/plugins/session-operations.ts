import { z } from 'zod'
import { projectScope } from './project-catalog'

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const handle = z.string().min(1).max(256)

export const sessionLaunchParams = z.strictObject({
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
  leaseId: token.optional()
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

export const sessionInspectResult = z.strictObject({
  found: z.boolean(),
  state: z.enum(['active', 'idle', 'waiting', 'ended', 'missing']),
  workspaceId: handle.nullable(),
  hostId: handle.nullable(),
  waitingReason: z.string().max(500).nullable()
})

export const sessionSetTitleParams = z.strictObject({
  projectKey: projectScope,
  sessionId: handle,
  title: z.string().min(1).max(200)
})

export const sessionSetTitleResult = z.strictObject({ ok: z.literal(true) })

export const sessionAgentsParams = z.strictObject({
  projectKey: projectScope,
  workspaceId: handle.optional()
})

export const sessionAgentsResult = z.strictObject({
  agents: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(200),
        isDefault: z.boolean()
      })
    )
    .max(100)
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

export type SessionLaunchParams = z.infer<typeof sessionLaunchParams>
export type SessionLaunchResult = z.infer<typeof sessionLaunchResult>
export type SessionStopParams = z.infer<typeof sessionStopParams>
export type SessionStopResult = z.infer<typeof sessionStopResult>
export type SessionInspectParams = z.infer<typeof sessionInspectParams>
export type SessionInspectResult = z.infer<typeof sessionInspectResult>
export type SessionSetTitleParams = z.infer<typeof sessionSetTitleParams>
export type SessionSetTitleResult = z.infer<typeof sessionSetTitleResult>
export type SessionAgentsParams = z.infer<typeof sessionAgentsParams>
export type SessionAgentsResult = z.infer<typeof sessionAgentsResult>
export type SessionListParams = z.infer<typeof sessionListParams>
export type SessionListResult = z.infer<typeof sessionListResult>
export type SessionSendParams = z.infer<typeof sessionSendParams>
export type SessionSendResult = z.infer<typeof sessionSendResult>
