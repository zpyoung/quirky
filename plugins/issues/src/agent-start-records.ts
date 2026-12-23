import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { requireIssue } from './issues-row-mapping'

export const startRequest = z.strictObject({
  projectKey: z.string().min(1),
  uid: z.string().min(1),
  revision: z.number().int().nonnegative(),
  operationId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/),
  mode: z.enum(['worktree', 'folder', 'session']),
  prompt: z.string().trim().min(1).max(65_536),
  agent: z.string().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  repoId: z.string().min(1).optional(),
  sessionId: z.string().min(1).max(256).optional()
})
export type StartRequest = z.infer<typeof startRequest>

const recordedRequest = startRequest.extend({ dispatchPrompt: z.string().max(65_536).optional() })

/** Reads the owner's request and the exact host payload, including starts saved before enrichment. */
export function readStartRequest(value: string): { request: StartRequest; prompt: string } {
  const { dispatchPrompt, ...request } = recordedRequest.parse(JSON.parse(value))
  return { request, prompt: dispatchPrompt ?? request.prompt }
}

const nullableText = z.string().nullable()
const startRow = z.object({
  digest: z.string(),
  issue_uid: z.string(),
  request: z.string(),
  status: z.enum(['uncertain', 'applied', 'refused', 'canceled']),
  attempt: z.number(),
  reservation: nullableText,
  agent: nullableText,
  workspace_id: nullableText,
  host_id: nullableText,
  branch: nullableText,
  session_id: nullableText,
  prompt_missed: z.number(),
  updated_at: z.number()
})
export type StartRow = z.infer<typeof startRow>

export function readStart(db: DatabaseSync, projectKey: string, operationId: string) {
  const row = db
    .prepare('SELECT * FROM agent_starts WHERE project_key=? AND operation=?')
    .get(projectKey, operationId)
  return row ? startRow.parse(row) : null
}

/** The request behind a start Reviews listed, unless the host has since refused it. */
export function uncertainStartRequest(db: DatabaseSync, projectKey: string, digest: string) {
  const row = db
    .prepare(
      "SELECT request FROM agent_starts WHERE project_key=? AND digest=? AND status<>'refused'"
    )
    .get(projectKey, digest)
  return row ? readStartRequest(String(row.request)).request : null
}

/** Uncertain starts, shaped like the work requests Reviews already lists. */
export function pendingAgentStarts(db: DatabaseSync, projectKey: string) {
  return db
    .prepare(
      `SELECT * FROM agent_starts WHERE project_key=? AND status='uncertain'
       ORDER BY updated_at LIMIT 25`
    )
    .all(projectKey)
    .map((value) => {
      const row = startRow.parse(value)
      const { request } = readStartRequest(row.request)
      const issue = requireIssue(db, row.issue_uid)
      return {
        request: {
          provider: 'agent',
          mode: request.mode,
          operationId: request.operationId,
          prompt: request.prompt,
          tracker: { id: issue.id, uid: issue.uid }
        },
        status: row.status,
        expiresAt: row.updated_at,
        digest: row.digest
      }
    })
}
