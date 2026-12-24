import type { Context } from '@quirky/plugin-sdk'
import {
  readStart,
  readStartRequest,
  startRequest,
  type StartRequest,
  type StartRow
} from './agent-start-records'
import { projectRepos, sessionsUnavailable } from './agent-start-options'
import { issueWorktreeName } from './issue-ids'
import { scopedIssue } from './issue-exchange'
import type { IssueStore, IssueWriteScope } from './issue-store'
import type { IssueActor, IssueRecord } from './issue-types'
import { beginWork, releaseIssueStart, reserveIssueStart } from './issues-claim'
import { IssuesError } from './issues-error'
import { upsertLink } from './issues-relations'
import { writeActivity } from './issues-activity'
import { buildIssueAgentPrompt, RELEASED_START_NOTE } from './issue-start-prompt'
import { requireIssue } from './issues-row-mapping'
import { digest } from './profile.mjs'
import type { ProjectCatalog } from './projects'
import { withLiveMarker } from './live-markers'

type StartHost = Pick<Context, 'contracts' | 'sessions' | 'workspaces'>

const actor: IssueActor = { kind: 'human' }
const PROMPT_MISSED =
  'The agent started but did not receive the prompt. Open the session and send it.'
const RELEASED = 'The owner released this start. Start the issue again to try once more.'
const inFlight = new Set<string>()

type Refusal = { status: 'refused'; reason: string; code?: string }
type Outcome =
  | { status: 'applied'; issue: IssueRecord; notice?: string }
  | Refusal
  /** `running` tells the panel to keep asking instead of offering a retry. */
  | { status: 'uncertain'; reason: string; running?: true }

const refused = (code: string, reason: string): Refusal => ({ status: 'refused', code, reason })
const unknownOutcome = (
  reason = 'The host did not reply. Check the outcome before trying again.'
) => ({ status: 'uncertain', reason }) as const

type Plan = { agent: string; workspaceId: string | null; hostId: string | null }

/** Settles everything the host can be asked before the issue is reserved. */
async function plan(
  context: StartHost,
  _catalog: ProjectCatalog,
  request: StartRequest
): Promise<Plan | Refusal> {
  const { projectKey, mode } = request
  const unavailable = sessionsUnavailable(context)
  if (unavailable) {
    return refused('unavailable', unavailable)
  }
  if (mode === 'session') {
    const { sessions } = await context.sessions.list({ projectKey })
    const session = sessions.find((item) => item.sessionId === request.sessionId)
    if (!session) {
      return refused('not_found', 'That session is no longer open.')
    }
    if (session.unavailable) {
      return refused('not_ready', session.unavailable)
    }
    return { agent: session.agent ?? 'agent', workspaceId: session.workspaceId, hostId: null }
  }
  const folder = projectKey.startsWith('folder:')
  if (folder !== (mode === 'folder')) {
    return refused('invalid_argument', 'This project does not support that way of starting.')
  }
  if (!folder && context.contracts.workspaces !== 1) {
    return refused('unavailable', 'This host cannot create worktrees for plugins.')
  }
  const agent =
    request.agent ??
    (await context.sessions.agents({ projectKey })).agents.find((item) => item.isDefault)?.id
  if (!agent) {
    return refused('agent_unavailable', 'Choose an agent.')
  }
  return { agent, workspaceId: folder ? projectKey.slice('folder:'.length) : null, hostId: null }
}

/** A worktree an earlier refused start left behind, so starting again does not create another. */
function leftoverWorktree(scope: IssueWriteScope, uid: string, catalog: ProjectCatalog) {
  const rows = scope.db
    .prepare(
      `SELECT workspace_id, host_id, branch FROM agent_starts
       WHERE issue_uid=? AND status IN ('refused','canceled') AND branch IS NOT NULL ORDER BY updated_at DESC`
    )
    .all(uid)
  return rows.find((row) => catalog.worktrees.some((tree) => tree.id === row.workspace_id))
}

function reserve(
  store: IssueStore,
  catalog: ProjectCatalog,
  request: StartRequest,
  planned: Plan,
  dispatchPrompt: string
): void {
  const { projectKey, uid, operationId } = request
  store.write(Date.now(), (scope) => {
    const issue = scopedIssue(scope.db, projectKey, uid)
    if (issue.revision !== request.revision) {
      throw new IssuesError('conflict', 'Issue was changed by someone else')
    }
    if (issue.status === 'done' || issue.status === 'canceled') {
      throw new IssuesError('conflict', `${issue.id} is already closed`)
    }
    if (issue.status === 'in_progress') {
      const worker = issue.workedBy?.kind === 'agent' ? ` by ${issue.workedBy.tool}` : ''
      throw new IssuesError('conflict', `${issue.id} is already being worked${worker}`)
    }
    const { reservationId } = reserveIssueStart(scope, issue, actor)
    // An unconfirmed launch may be running, so only its outcome can free the issue.
    scope.db
      .prepare('UPDATE issue_work_reservations SET expires_at=NULL WHERE holder_ref=?')
      .run(reservationId)
    const reuse = request.mode === 'worktree' ? leftoverWorktree(scope, uid, catalog) : undefined
    scope.db
      .prepare(
        `INSERT INTO agent_starts
           (project_key, operation, digest, issue_uid, request, status, attempt, reservation,
            agent, workspace_id, host_id, branch, updated_at)
         VALUES (?,?,?,?,?,'uncertain',1,?,?,?,?,?,?)
         ON CONFLICT(project_key, operation) DO UPDATE SET
           request=excluded.request, status='uncertain', attempt=attempt+1,
           reservation=excluded.reservation, agent=excluded.agent, updated_at=excluded.updated_at,
           workspace_id=excluded.workspace_id, host_id=excluded.host_id, branch=excluded.branch`
      )
      .run(
        projectKey,
        operationId,
        digest(JSON.stringify(['agent', projectKey, operationId])),
        uid,
        JSON.stringify({ ...request, dispatchPrompt }),
        reservationId,
        planned.agent,
        reuse ? String(reuse.workspace_id) : planned.workspaceId,
        reuse?.host_id ? String(reuse.host_id) : planned.hostId,
        reuse ? String(reuse.branch) : null,
        scope.now
      )
  })
}

function release(store: IssueStore, request: StartRequest, refusal: Refusal): Refusal {
  const { projectKey, operationId } = request
  store.write(Date.now(), (scope) => {
    const row = readStart(scope.db, projectKey, operationId)
    if (row?.status !== 'uncertain' || !row.reservation) {
      return
    }
    releaseIssueStart(scope, row.reservation)
    scope.db
      .prepare(
        `UPDATE agent_starts SET status='refused', reservation=NULL, updated_at=?
         WHERE project_key=? AND operation=?`
      )
      .run(scope.now, projectKey, operationId)
    scope.touch(projectKey)
  })
  return refusal
}

function commit(
  store: IssueStore,
  request: StartRequest,
  sessionId: string,
  promptMissed = false
): IssueRecord {
  const { projectKey, uid, operationId, mode } = request
  return store.write(Date.now(), (scope) => {
    const row = readStart(scope.db, projectKey, operationId)
    const issue = scopedIssue(scope.db, projectKey, uid)
    if (!row || row.status !== 'uncertain') {
      return issue
    }
    if (row.reservation) {
      releaseIssueStart(scope, row.reservation)
    }
    const agent = row.agent ?? 'agent'
    const worktreeId = projectKey.startsWith('folder:') ? null : row.workspace_id
    const session = { agentSessionId: sessionId, ...(worktreeId ? { worktreeId } : {}) }
    if (['todo', 'backlog', 'triage'].includes(issue.status)) {
      const worker: IssueActor = {
        kind: 'agent',
        tool: agent,
        model: null,
        session,
        ...(worktreeId ? { worktreeId } : {}),
        ...(row.branch ? { branch: row.branch } : {})
      }
      beginWork(scope, issue, worker, actor)
    }
    if (mode === 'worktree' && worktreeId && row.branch) {
      upsertLink(
        scope,
        requireIssue(scope.db, uid),
        { kind: 'worktree', worktreeId, name: row.branch, branch: row.branch },
        actor
      )
    }
    upsertLink(
      scope,
      requireIssue(scope.db, uid),
      { kind: 'session', session, label: agent },
      actor
    )
    scope.db
      .prepare(
        `UPDATE agent_starts
         SET status='applied', reservation=NULL, session_id=?, prompt_missed=?, updated_at=?
         WHERE project_key=? AND operation=?`
      )
      .run(sessionId, promptMissed ? 1 : 0, scope.now, projectKey, operationId)
    scope.touch(projectKey)
    return requireIssue(scope.db, uid)
  }).value
}

/** Runs the host calls for a reserved start. Every step is safe to repeat under its operation id. */
async function dispatch(
  store: IssueStore,
  context: StartHost,
  catalog: ProjectCatalog,
  request: StartRequest,
  retry: boolean
): Promise<Outcome> {
  const { projectKey, operationId } = request
  const read = (): StartRow => {
    const row = readStart(store.connection(), projectKey, operationId)
    if (!row) {
      throw new IssuesError('not_found', 'Unknown start')
    }
    return row
  }
  // The host may remember a refusal, so each attempt after one needs new ids.
  const step = (name: string) => digest(JSON.stringify([projectKey, operationId, name]))
  const settle = (code: string, reason: string) =>
    // An offline host says nothing about what an earlier attempt already did there.
    retry && code === 'peer_offline'
      ? unknownOutcome(reason)
      : release(store, request, refused(code, reason))
  let row = read()
  const issue = scopedIssue(store.connection(), projectKey, request.uid)
  const { prompt } = readStartRequest(row.request)

  if (request.mode === 'session') {
    const sessionId = request.sessionId ?? ''
    const sent = await context.sessions.send({
      operationId: step(`send:${row.attempt}`),
      projectKey,
      sessionId,
      prompt
    })
    return sent.status === 'sent'
      ? { status: 'applied', issue: commit(store, request, sessionId) }
      : settle(sent.code, sent.reason)
  }

  let created = false
  if (request.mode === 'worktree' && !row.branch) {
    const repos = projectRepos(projectKey, catalog)
    const repoId = request.repoId ?? (repos.length === 1 ? repos[0]?.id : undefined)
    if (!repoId || !repos.some((repo) => repo.id === repoId)) {
      return settle('repo_not_found', 'Choose a repository in this project.')
    }
    const worktree = await context.workspaces.createWorktree({
      operationId: step(`worktree:${row.attempt}`),
      projectKey,
      repoId,
      branch: request.name ?? issueWorktreeName(issue.id, issue.title)
    })
    if (worktree.status === 'refused') {
      return settle(worktree.code, worktree.reason)
    }
    store.write(Date.now(), (scope) => {
      scope.db
        .prepare(
          `UPDATE agent_starts SET workspace_id=?, host_id=?, branch=?
           WHERE project_key=? AND operation=?`
        )
        .run(worktree.workspaceId, worktree.hostId, worktree.branch, projectKey, operationId)
    })
    created = true
    row = read()
  }

  const launched = await context.sessions.launch({
    operationId: step(`launch:${row.attempt}`),
    projectKey,
    workspaceId: row.workspace_id ?? '',
    ...(row.host_id ? { hostId: row.host_id } : {}),
    agent: row.agent ?? '',
    title: `${issue.id} ${issue.title}`.slice(0, 200),
    prompt
  })
  if (launched.status === 'started') {
    const missed = launched.promptDelivered === false
    return { status: 'applied', issue: commit(store, request, launched.sessionId, missed) }
  }
  const kept = created || (request.mode === 'worktree' && row.branch)
  return settle(
    launched.code,
    kept
      ? `The worktree ${row.branch} was created, but the agent did not start: ${launched.reason}`
      : launched.reason
  )
}

/**
 * Starts an agent on an issue at most once per operation id. A lost reply leaves the start
 * uncertain with the issue reserved; the same request reconciles it through the host.
 */
export async function startAgent(
  store: IssueStore,
  context: StartHost,
  catalog: ProjectCatalog,
  input: unknown
): Promise<Outcome> {
  const request = startRequest.parse(input)
  const { projectKey, operationId } = request
  const key = JSON.stringify([projectKey, operationId])
  if (inFlight.has(key)) {
    return { ...unknownOutcome('This start is still running.'), running: true }
  }
  inFlight.add(key)
  try {
    const prior = readStart(store.connection(), projectKey, operationId)
    if (
      prior &&
      prior.status !== 'refused' &&
      JSON.stringify(readStartRequest(prior.request).request) !== JSON.stringify(request)
    ) {
      return refused('conflict', 'This operation is already bound to a different start.')
    }
    if (prior && prior.issue_uid !== request.uid) {
      return refused('conflict', 'This operation belongs to another issue.')
    }
    const applied = () => ({
      status: 'applied' as const,
      issue: withLiveMarker(
        store.connection(),
        scopedIssue(store.connection(), projectKey, request.uid)
      ),
      ...(readStart(store.connection(), projectKey, operationId)?.prompt_missed
        ? { notice: PROMPT_MISSED }
        : {})
    })
    if (prior?.status === 'applied') {
      return applied()
    }
    if (prior?.status === 'canceled') {
      return refused('canceled', RELEASED)
    }
    const retry = prior?.status === 'uncertain'
    if (!retry) {
      const issue = scopedIssue(store.connection(), projectKey, request.uid)
      const prompt = buildIssueAgentPrompt(issue, request.prompt)
      if (prompt.length > 65_536) {
        return refused(
          'invalid_argument',
          'Shorten the prompt to leave room for the issue context.'
        )
      }
      const planned = await plan(context, catalog, request)
      if ('status' in planned) {
        return planned
      }
      reserve(store, catalog, request, planned, prompt)
    }
    const outcome = await dispatch(store, context, catalog, request, retry)
    return outcome.status === 'applied' ? applied() : outcome
  } catch (error) {
    if (readStart(store.connection(), projectKey, operationId)?.status === 'uncertain') {
      return unknownOutcome()
    }
    if (error instanceof IssuesError) {
      const reason = error.details?.reason
      return refused(typeof reason === 'string' ? reason : error.code, error.message)
    }
    throw error
  } finally {
    inFlight.delete(key)
  }
}

/**
 * Frees an issue held by a start the host can never account for, on the owner's word that no
 * agent is running. The operation stays spent, so replaying it starts nothing.
 */
export function releaseAgentStart(store: IssueStore, input: unknown): Refusal {
  const { projectKey, uid, operationId } = startRequest.parse(input)
  if (inFlight.has(JSON.stringify([projectKey, operationId]))) {
    throw new IssuesError('conflict', 'This start is still running. Wait for it to finish.')
  }
  return store.write(Date.now(), (scope) => {
    const row = readStart(scope.db, projectKey, operationId)
    if (row?.status !== 'uncertain') {
      throw new IssuesError('conflict', 'Only an unconfirmed start can be released')
    }
    if (row.reservation) {
      releaseIssueStart(scope, row.reservation)
    }
    scope.db
      .prepare(
        `UPDATE agent_starts SET status='canceled', reservation=NULL, updated_at=?
         WHERE project_key=? AND operation=?`
      )
      .run(scope.now, projectKey, operationId)
    writeActivity(scope, {
      subjectUid: scopedIssue(scope.db, projectKey, uid).uid,
      actor,
      type: 'comment',
      body: RELEASED_START_NOTE
    })
    scope.touch(projectKey)
    return refused('canceled', RELEASED)
  }).value
}
