import type { WorkstreamsDb } from '../store/workstreams-db'
import {
  dropLaunch,
  repeatLaunch,
  saveLiaison,
  sendLaunch,
  type LiaisonPorts
} from './liaison-launch'
import { buildLiaisonPreamble, type WorkstreamRecord } from './workstream-types'

type LiaisonToggle = {
  operationId: string
  projectKey: string
  workstreamId: string
  enabled: boolean
}

type LiaisonToggleResult =
  | { ok: true; workstream: WorkstreamRecord }
  | { ok: false; code: string; reason: string }

const NOT_ACTIVE = {
  ok: false,
  code: 'not_active',
  reason: 'The workstream was closed or changed. Refresh to see its current state.'
} as const

function isClosed(ws: WorkstreamRecord): boolean {
  return ws.status === 'closing' || ws.status === 'archived'
}

/**
 * Turns the liaison on or off. Starting or stopping its agent takes seconds, so the outcome is
 * merged into a fresh record, and an agent that can't be recorded there is stopped.
 */
export async function setWorkstreamLiaison(
  db: WorkstreamsDb,
  ports: LiaisonPorts,
  nowMs: () => number,
  input: LiaisonToggle
): Promise<LiaisonToggleResult> {
  const ws = db.getWorkstream(input.projectKey, input.workstreamId)
  if (!ws) {
    return { ok: false, code: 'not_found', reason: 'Workstream not found.' }
  }
  return input.enabled
    ? enableLiaison(db, ports, nowMs, input, ws)
    : disableLiaison(db, ports.sessions, nowMs, input, ws)
}

async function enableLiaison(
  db: WorkstreamsDb,
  ports: LiaisonPorts,
  nowMs: () => number,
  input: LiaisonToggle,
  ws: WorkstreamRecord
): Promise<LiaisonToggleResult> {
  if (isClosed(ws)) {
    return NOT_ACTIVE
  }
  const { sessions } = ports
  if (ws.liaisonSessionId || !sessions || !ws.homeWorkspaceId) {
    if (!ws.liaisonEnabled) {
      ws.liaisonEnabled = true
      saveLiaison(db, nowMs, ws)
    }
    return { ok: true, workstream: ws }
  }
  // Why saved first: a later try repeats this exact launch, and turning it off meanwhile sticks.
  const repeated = ws.liaisonLaunch !== undefined
  const launch = ws.liaisonLaunch ?? {
    operationId: `liaison:${ws.id}:${ws.revision}`,
    systemPrompt: buildLiaisonPreamble(ws)
  }
  if (!ws.liaisonEnabled || !repeated) {
    ws.liaisonEnabled = true
    ws.liaisonLaunch = launch
    saveLiaison(db, nowMs, ws)
  }
  const launched = repeated
    ? await repeatLaunch(db, { ...ports, sessions }, ws, ws.homeWorkspaceId, launch)
    : await sendLaunch(sessions, ws, ws.homeWorkspaceId, launch)
  if (launched && 'ok' in launched) {
    return launched
  }
  if (!launched) {
    const record = dropLaunch(db, nowMs, ws, launch.operationId, { turnOff: false })
    if (!record) {
      return NOT_ACTIVE
    }
    // Turned off while checking stays off; otherwise the dropped launch is replaced once.
    return record.liaisonEnabled
      ? enableLiaison(db, ports, nowMs, input, record)
      : { ok: true, workstream: record }
  }
  if (launched.status === 'refused') {
    dropLaunch(db, nowMs, ws, launch.operationId, { turnOff: true })
    return { ok: false, code: launched.code, reason: launched.reason }
  }
  const isRecorded = (record: WorkstreamRecord) =>
    record.sessions.some((session) => session.sessionId === launched.sessionId)
  const current = db.transaction(() => {
    const record = db.getWorkstream(ws.projectKey, ws.id)
    if (
      !record ||
      isClosed(record) ||
      record.lifecycleEpoch !== ws.lifecycleEpoch ||
      record.homeWorkspaceId !== ws.homeWorkspaceId
    ) {
      return null
    }
    if (!record.liaisonEnabled || record.liaisonSessionId || isRecorded(record)) {
      return record
    }
    record.liaisonSessionId = launched.sessionId
    delete record.liaisonLaunch
    record.sessions.push({
      sessionId: launched.sessionId,
      role: 'liaison',
      memberKey: record.members[0]?.memberKey ?? null,
      hostId: record.ownerHostId,
      agent: launched.agent,
      model: launched.model,
      startedAt: launched.startedAt,
      stoppedAt: null
    })
    saveLiaison(db, nowMs, record)
    return record
  })
  if (current && isRecorded(current)) {
    return { ok: true, workstream: current }
  }
  await sessions.stop({
    operationId: `${input.operationId}:liaison-unrecorded`,
    projectKey: ws.projectKey,
    sessionId: launched.sessionId
  })
  const dropped = dropLaunch(db, nowMs, ws, launch.operationId, { turnOff: false })
  return current ? { ok: true, workstream: dropped ?? current } : NOT_ACTIVE
}

async function disableLiaison(
  db: WorkstreamsDb,
  sessions: LiaisonPorts['sessions'],
  nowMs: () => number,
  input: LiaisonToggle,
  ws: WorkstreamRecord
): Promise<LiaisonToggleResult> {
  if (ws.status === 'closing') {
    return NOT_ACTIVE
  }
  // saved before the agent stops, so a close that starts meanwhile keeps it off.
  if (ws.liaisonEnabled) {
    ws.liaisonEnabled = false
    saveLiaison(db, nowMs, ws)
  }
  const stopped = ws.liaisonSessionId
  if (!sessions || !stopped) {
    return { ok: true, workstream: ws }
  }
  await sessions.stop({
    operationId: `${input.operationId}:liaison-stop`,
    projectKey: ws.projectKey,
    sessionId: stopped
  })
  return db.transaction(() => {
    const record = db.getWorkstream(ws.projectKey, ws.id)
    if (!record) {
      return NOT_ACTIVE
    }
    // Why closing is left alone: close stops the liaison itself and records that.
    if (record.status === 'closing' || record.liaisonSessionId !== stopped) {
      return { ok: true, workstream: record }
    }
    record.liaisonEnabled = false
    record.liaisonSessionId = null
    for (const session of record.sessions) {
      if (session.sessionId === stopped) {
        session.stoppedAt ??= new Date(nowMs()).toISOString()
      }
    }
    saveLiaison(db, nowMs, record)
    return { ok: true, workstream: record }
  })
}
