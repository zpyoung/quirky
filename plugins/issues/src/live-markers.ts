import type { DatabaseSync } from 'node:sqlite'
import type { Context } from '@quirky/plugin-sdk'
import type { IssueStore } from './issue-store'
import type { IssueRecord } from './issue-types'
import { hydrateIssues, loadIssueRows } from './issues-row-mapping'

export type LiveMarker =
  | { kind: 'pr'; number: number; checks: 'success' | 'failure' | 'pending' | null }
  | { kind: 'agent'; agent: string }

const SESSIONS_PER_TICK = 5

function sessionEnded(db: DatabaseSync, uid: string, sessionId: string): boolean {
  return Boolean(
    db
      .prepare(
        'SELECT 1 FROM agent_starts WHERE issue_uid=? AND session_id=? AND session_ended=1 LIMIT 1'
      )
      .get(uid, sessionId)
  )
}

/** The live work on an issue: its open pull request, else the agent working it. */
function liveMarker(db: DatabaseSync, issue: IssueRecord): LiveMarker | null {
  for (const work of issue.linkedWork) {
    if (work.kind === 'pr' && (work.state === 'open' || work.state === 'draft')) {
      const checks = work.checks && work.checks !== 'none' ? work.checks : null
      return { kind: 'pr', number: work.number, checks }
    }
  }
  const worker = issue.workedBy
  if (issue.status !== 'in_progress' || worker?.kind !== 'agent') {
    return null
  }
  const { agentSessionId } = worker.session
  return agentSessionId && sessionEnded(db, issue.uid, agentSessionId)
    ? null
    : { kind: 'agent', agent: worker.tool }
}

export function withLiveMarker(db: DatabaseSync, issue: IssueRecord) {
  return { ...issue, live: liveMarker(db, issue) }
}

/** Adds markers to the summary rows the panel inbox reads, which carry only a uid. */
export function withRowMarkers<T extends Record<string, unknown>>(db: DatabaseSync, rows: T[]) {
  const issues = hydrateIssues(
    db,
    loadIssueRows(
      db,
      rows.map((row) => String(row.uid))
    )
  )
  const markers = new Map(issues.map((issue) => [issue.uid, liveMarker(db, issue)]))
  return rows.map((row) => ({ ...row, live: markers.get(String(row.uid)) ?? null }))
}

/** Asks the host about a few of the project's started sessions, oldest answer first. */
export async function refreshSessions(
  store: IssueStore,
  context: Pick<Context, 'sessions' | 'contracts'>,
  projectKey: string
): Promise<number> {
  if (context.contracts?.sessions !== 1) {
    return 0
  }
  const rows = store
    .connection()
    .prepare(
      `SELECT operation, session_id FROM agent_starts
       WHERE project_key=? AND status='applied' AND session_ended=0 AND session_id IS NOT NULL
       ORDER BY checked_at LIMIT ?`
    )
    .all(projectKey, SESSIONS_PER_TICK)
  let failures = 0
  for (const row of rows) {
    let ended = false
    try {
      const session = await context.sessions.inspect({
        projectKey,
        sessionId: String(row.session_id)
      })
      ended = session.state === 'ended' || session.state === 'missing'
    } catch {
      failures++
    }
    store.write(Date.now(), (scope) => {
      scope.db
        .prepare(
          `UPDATE agent_starts SET session_ended=?, checked_at=?
           WHERE project_key=? AND operation=?`
        )
        .run(ended ? 1 : 0, scope.now, projectKey, String(row.operation))
      if (ended) {
        scope.touch(projectKey)
      }
    })
  }
  return failures
}
