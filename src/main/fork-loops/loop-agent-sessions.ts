import { createHash } from 'node:crypto'
import { z } from 'zod'
import { MAIN_MEMBER_ID, type LoopAgentBinding } from '../../shared/fork-loops/loop-agent-plan'
import { memberLaunchOverrides } from '../../shared/fork-loops/loop-agent-permission'
import { isTuiAgent } from '../../shared/tui-agent-config'
import type Database from '../sqlite/sync-database'
import { LoopStoreError, type StoredIteration, type StoredLoop } from './loop-database'

/** What a session was asked to run. A terminal agent doesn't say which model it really uses. */
const LoopSessionBindingSchema = z.object({
  agent: z.string().refine(isTuiAgent),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  permission: z.string().nullable(),
  /** Of the person's own launch arguments, which can hold secrets. */
  argsDigest: z.string().nullable()
})
export type LoopSessionBinding = z.infer<typeof LoopSessionBindingSchema>

const SessionStateSchema = z.enum(['starting', 'active', 'releasing', 'released', 'failed', 'lost'])
type SessionState = z.infer<typeof SessionStateSchema>

const SessionRowSchema = z.object({
  seq: z.number(),
  member: z.string(),
  binding_json: z.string(),
  tab_id: z.string().nullable(),
  pane_key: z.string().nullable(),
  pty_id: z.string().nullable(),
  state: SessionStateSchema,
  detail: z.string().nullable(),
  started_at: z.number(),
  ended_at: z.number().nullable()
})

export type LoopSessionPane = Pick<StoredLoop, 'tabId' | 'paneKey' | 'ptyId'>

/** One run of one agent for a loop. Only one at a time is `active` or `releasing`. */
export type LoopAgentSession = LoopSessionPane & {
  seq: number
  member: string
  binding: LoopSessionBinding
  state: SessionState
  /** Why it failed, or how the host knows it ended. */
  detail: string | null
  startedAt: number
  endedAt: number | null
}

const NO_PANE: LoopSessionPane = { tabId: null, paneKey: null, ptyId: null }
const COLUMNS =
  'seq, member, binding_json, tab_id, pane_key, pty_id, state, detail, started_at, ended_at'
const OPEN_STATES: ReadonlySet<SessionState> = new Set(['starting', 'active', 'releasing'])

function toSession(raw: unknown): LoopAgentSession {
  const row = SessionRowSchema.parse(raw)
  return {
    seq: row.seq,
    member: row.member,
    binding: LoopSessionBindingSchema.parse(JSON.parse(row.binding_json)),
    tabId: row.tab_id,
    paneKey: row.pane_key,
    ptyId: row.pty_id,
    state: row.state,
    detail: row.detail,
    startedAt: row.started_at,
    endedAt: row.ended_at
  }
}

/** Oldest first. */
export function readSessions(db: Database.Database, loopId: string): LoopAgentSession[] {
  return db
    .prepare(`SELECT ${COLUMNS} FROM loop_agent_sessions WHERE loop_id = ? ORDER BY seq ASC`)
    .all(loopId)
    .map(toSession)
}

export function readSession(
  db: Database.Database,
  loopId: string,
  seq: number
): LoopAgentSession | null {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM loop_agent_sessions WHERE loop_id = ? AND seq = ?`)
    .get(loopId, seq)
  return row ? toSession(row) : null
}

/** The session whose agent may be sent work, or is being ended before another one may. */
export function readWorkingSession(db: Database.Database, loopId: string): LoopAgentSession | null {
  const row = db
    .prepare(
      `SELECT ${COLUMNS} FROM loop_agent_sessions
       WHERE loop_id = ? AND state IN ('active', 'releasing')`
    )
    .get(loopId)
  return row ? toSession(row) : null
}

export function insertSession(
  db: Database.Database,
  loopId: string,
  session: Pick<LoopAgentSession, 'member' | 'binding' | 'state'> & { pane?: LoopSessionPane },
  at: number
): number {
  const seq = (readSessions(db, loopId).at(-1)?.seq ?? 0) + 1
  const { tabId, paneKey, ptyId } = session.pane ?? NO_PANE
  db.prepare(
    `INSERT INTO loop_agent_sessions (loop_id, seq, member, binding_json, tab_id, pane_key, pty_id,
       state, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    loopId,
    seq,
    session.member,
    JSON.stringify(session.binding),
    tabId,
    paneKey,
    ptyId,
    session.state,
    at
  )
  return seq
}

export function setSessionPane(
  db: Database.Database,
  loopId: string,
  seq: number,
  { tabId, paneKey, ptyId }: LoopSessionPane
): void {
  db.prepare(
    `UPDATE loop_agent_sessions SET tab_id = ?, pane_key = ?, pty_id = ?
     WHERE loop_id = ? AND seq = ?`
  ).run(tabId, paneKey, ptyId, loopId, seq)
}

export function setSessionState(
  db: Database.Database,
  loopId: string,
  seq: number,
  { state, detail, at }: { state: SessionState; detail: string | null; at: number }
): void {
  db.prepare(
    `UPDATE loop_agent_sessions SET state = ?, detail = ?, ended_at = ?
     WHERE loop_id = ? AND seq = ?`
  ).run(state, detail, OPEN_STATES.has(state) ? null : at, loopId, seq)
}

function textOption(loop: Pick<StoredLoop, 'launchOverrides'>, option: string): string | null {
  const value = loop.launchOverrides?.optionValues?.[option]
  return typeof value === 'string' ? value : null
}

/** What `member` is started with. `permission` is the mode the host found it eligible with. */
export function sessionBindingOf(
  loop: Pick<StoredLoop, 'agent' | 'launchOverrides'>,
  member: string,
  chosen: { binding: LoopAgentBinding; permission: string | null } | null
): LoopSessionBinding {
  if (member !== MAIN_MEMBER_ID && chosen) {
    const { agent, model = null, effort = null } = chosen.binding
    return { agent, model, effort, permission: chosen.permission, argsDigest: null }
  }
  const { agentArgs, model } = loop.launchOverrides ?? {}
  return {
    agent: loop.agent,
    model: model ?? null,
    effort: textOption(loop, 'effort'),
    permission: textOption(loop, 'permissionMode'),
    argsDigest: agentArgs ? createHash('sha256').update(agentArgs).digest('hex') : null
  }
}

/**
 * The loop as the agent of `session` sees it. `loop.agent` stays the one the person chose; launches,
 * readiness and usage follow whoever works.
 */
export function actingLoop<T extends Pick<StoredLoop, 'agent' | 'launchOverrides'>>(
  loop: T,
  session: Pick<LoopAgentSession, 'member' | 'binding'> | null
): T {
  if (!session || session.member === MAIN_MEMBER_ID) {
    return loop
  }
  const { agent, model, effort, permission } = session.binding
  const binding: LoopAgentBinding = {
    agent,
    ...(model === null ? {} : { model }),
    ...(effort === null ? {} : { effort })
  }
  return { ...loop, agent, launchOverrides: memberLaunchOverrides(binding, permission) }
}

/** The loop as whoever works now sees it; without an agent plan that is its own agent. */
export function workingLoop<T extends Pick<StoredLoop, 'id' | 'agent' | 'launchOverrides'>>(
  loop: T,
  agents: { working(loopId: string): LoopAgentSession | null } | undefined
): T {
  return actingLoop(loop, agents?.working(loop.id) ?? null)
}

/**
 * Whether the agent at work was started after `attempt`, which so ran in another session. Only the
 * stored sessions still show that after a restart; without an agent plan it is never known.
 */
export function isSessionNewSince(
  { agentSession }: Pick<StoredIteration, 'agentSession'>,
  loopId: string,
  agents: { working(loopId: string): LoopAgentSession | null } | undefined
): boolean {
  const working = agents?.working(loopId) ?? null
  // work from before the agent plan was done in the session that the plan found
  return working !== null && (agentSession ?? 1) !== working.seq
}

/**
 * Keeps the session rows in step with the terminal a loop is bound to, whichever way it got there: a
 * fresh session, a retry after a crash or a reopened tab. Only `updateLoop` and `insertLoop` call it.
 */
export function recordBoundPane(db: Database.Database, loop: StoredLoop, at: number): void {
  const { id, tabId, paneKey, ptyId } = loop
  const pane = { tabId, paneKey, ptyId }
  const working = readWorkingSession(db, id)
  if (!working) {
    if (loop.config.agents) {
      const binding = sessionBindingOf(loop, MAIN_MEMBER_ID, null)
      insertSession(db, id, { member: MAIN_MEMBER_ID, binding, state: 'active', pane }, at)
    }
    return
  }
  if (ptyId === null) {
    return
  }
  if (working.ptyId === null || working.ptyId === ptyId) {
    setSessionPane(db, id, working.seq, pane)
    return
  }
  if (working.state === 'releasing') {
    throw new LoopStoreError(
      'loop_invalid_transition',
      `Loop ${id} is changing its agent and can't take another terminal`
    )
  }
  const { member, binding } = working
  setSessionState(db, id, working.seq, { state: 'released', detail: 'relaunched', at })
  const seq = insertSession(db, id, { member, binding, state: 'active', pane }, at)
  // an iteration is filed before its fresh session starts
  db.prepare('UPDATE iterations SET agent_session = ? WHERE loop_id = ? AND ended_at IS NULL').run(
    seq,
    id
  )
}
