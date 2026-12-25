import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import type { WorkstreamRecord } from './workstream-types'

export type LiaisonPorts = {
  sessions?: Context['sessions']
  workspaces?: Context['workspaces']
}

type SavedLaunch = NonNullable<WorkstreamRecord['liaisonLaunch']>
type Launched = Awaited<ReturnType<Context['sessions']['launch']>>

// Why not conflict: the host also answers that while a launch is still running.
const OUTCOME_LOST = /agent_session_operation_(unknown|expired)/

export const STRAY_AGENT = {
  ok: false,
  code: 'stray_agent',
  reason:
    'The last liaison start was lost, and an agent this workstream doesn’t know may still be in its home workspace, or that couldn’t be checked. Nothing was started. Stop any such agent in Agent sessions and close its terminal, then start the liaison again.'
} as const

export function saveLiaison(
  db: WorkstreamsDb,
  nowMs: () => number,
  record: WorkstreamRecord
): void {
  const revision = record.revision
  record.revision += 1
  record.updatedAt = nowMs()
  if (!db.updateWorkstreamCas(record, revision)) {
    throw new Error('Workstream changed while saving its liaison.')
  }
}

/** Forgets a launch whose agent will never run, so the next try starts a new one. */
export function dropLaunch(
  db: WorkstreamsDb,
  nowMs: () => number,
  ws: WorkstreamRecord,
  operationId: string,
  { turnOff }: { turnOff: boolean }
): WorkstreamRecord | null {
  return db.transaction(() => {
    const record = db.getWorkstream(ws.projectKey, ws.id)
    if (record?.liaisonLaunch?.operationId !== operationId) {
      return record ?? null
    }
    delete record.liaisonLaunch
    if (turnOff && !record.liaisonSessionId) {
      record.liaisonEnabled = false
    }
    saveLiaison(db, nowMs, record)
    return record
  })
}

export function sendLaunch(
  sessions: Context['sessions'],
  ws: WorkstreamRecord,
  homeWorkspaceId: string,
  launch: SavedLaunch
): Promise<Launched> {
  return sessions.launch({
    ...launch,
    projectKey: ws.projectKey,
    workspaceId: homeWorkspaceId,
    hostId: ws.ownerHostId,
    agent: ws.liaisonAgent,
    model: ws.liaisonModel,
    title: `${ws.name} · Liaison`
  })
}

/** False when an agent the workstream never recorded is in its home, or that can't be checked. */
async function isHomeFreeOfStrayAgents(
  db: WorkstreamsDb,
  { sessions, workspaces }: LiaisonPorts,
  ws: WorkstreamRecord,
  homeWorkspaceId: string
): Promise<boolean> {
  if (!sessions || !workspaces || ws.ownerHostId !== 'local') {
    return false
  }
  try {
    const home = await workspaces.inspect({
      projectKey: ws.projectKey,
      workspaceId: homeWorkspaceId,
      hostId: ws.ownerHostId
    })
    const directory = await sessions.list({ projectKey: ws.projectKey })
    const here = directory.sessions.filter((session) => session.workspaceId === homeWorkspaceId)
    const recorded = db.getWorkstream(ws.projectKey, ws.id)?.sessions ?? []
    return (
      home.exists &&
      home.reachable &&
      home.activeSessions <= here.length &&
      here.every((session) => recorded.some((known) => known.sessionId === session.sessionId))
    )
  } catch {
    return false
  }
}

/** Repeats a saved launch. Null when a new one may safely replace it. */
export async function repeatLaunch(
  db: WorkstreamsDb,
  ports: LiaisonPorts & { sessions: Context['sessions'] },
  ws: WorkstreamRecord,
  homeWorkspaceId: string,
  launch: SavedLaunch
): Promise<Launched | typeof STRAY_AGENT | null> {
  let launched: Launched
  try {
    launched = await sendLaunch(ports.sessions, ws, homeWorkspaceId, launch)
  } catch (error) {
    if (!(error instanceof Error && OUTCOME_LOST.test(error.message))) {
      throw error
    }
    return (await isHomeFreeOfStrayAgents(db, ports, ws, homeWorkspaceId)) ? null : STRAY_AGENT
  }
  if (launched.status === 'refused') {
    return launched
  }
  const { state } = await ports.sessions.inspect({
    projectKey: ws.projectKey,
    sessionId: launched.sessionId
  })
  if (state !== 'ended' && state !== 'missing') {
    return launched
  }
  // a listing can miss a running terminal; stopping throws unless it can tell, so nothing starts.
  await ports.sessions.stop({
    operationId: `${launch.operationId}:replaced`,
    projectKey: ws.projectKey,
    sessionId: launched.sessionId
  })
  return null
}
