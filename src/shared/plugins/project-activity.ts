import { z } from 'zod'
import { projectScope } from './project-catalog'

export const PROJECT_ACTIVITY_LIMIT = 50

const projectKey = projectScope
const id = z.string().min(1).max(256)
const title = z.string().min(1).max(300)
const total = z.int().nonnegative()

export const projectActivityReadParams = z.strictObject({ projectKey })
export const projectActivitySessionsResult = z.strictObject({
  sessions: z
    .array(
      z.strictObject({
        id,
        title,
        agent: z.string().min(1).nullable(),
        workspaceName: z.string().max(300),
        /** `unknown` when the host that runs it can't be reached. */
        state: z.enum(['active', 'idle', 'waiting', 'unknown'])
      })
    )
    .max(PROJECT_ACTIVITY_LIMIT),
  total
})
export type ProjectActivitySessions = z.infer<typeof projectActivitySessionsResult>

export const projectActivityDecisionsResult = z.strictObject({
  decisions: z
    .array(
      z.strictObject({
        id,
        title,
        /** What asks, in words: a Workstream, a workspace or an agent. */
        from: z.string().min(1).max(300),
        since: z.int().nonnegative()
      })
    )
    .max(PROJECT_ACTIVITY_LIMIT),
  total
})
export type ProjectActivityDecisions = z.infer<typeof projectActivityDecisionsResult>

export const projectActivityOpenParams = z.strictObject({
  projectKey,
  item: z.strictObject({ kind: z.enum(['session', 'decision']), id })
})
export const projectActivityOpenResult = z.strictObject({
  result: z.enum(['opened', 'missing', 'unavailable'])
})
export type ProjectActivityOpenResult = z.infer<typeof projectActivityOpenResult>

/** What a panel names to open one of its granted project's sessions. Where it lives never leaves the host. */
export const agentSessionOpenParams = z.strictObject({ projectKey, sessionId: id })
export type AgentSessionOpenTarget = z.infer<typeof agentSessionOpenParams>

/** What the app's own window shows. It holds workspace IDs, so no plugin ever receives it. */
export type ProjectActivityWindowTarget =
  | { kind: 'decision'; itemId: string }
  | {
      kind: 'session'
      /** A raw worktree ID, or a `folder:` key. */
      workspaceId: string
      surface:
        | { kind: 'chat'; sessionId: string }
        | { kind: 'terminal'; tabId: string; leafId: string }
        | null
    }
