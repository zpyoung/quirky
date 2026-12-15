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
    startedAt: z.string().min(1)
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

export type SessionLaunchParams = z.infer<typeof sessionLaunchParams>
export type SessionLaunchResult = z.infer<typeof sessionLaunchResult>
export type SessionStopParams = z.infer<typeof sessionStopParams>
export type SessionStopResult = z.infer<typeof sessionStopResult>
export type SessionInspectParams = z.infer<typeof sessionInspectParams>
export type SessionInspectResult = z.infer<typeof sessionInspectResult>
export type SessionSetTitleParams = z.infer<typeof sessionSetTitleParams>
export type SessionSetTitleResult = z.infer<typeof sessionSetTitleResult>
