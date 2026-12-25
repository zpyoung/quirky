import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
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

function saveLiaison(db: WorkstreamsDb, nowMs: () => number, record: WorkstreamRecord): void {
  const revision = record.revision
  record.revision += 1
  record.updatedAt = nowMs()
  if (!db.updateWorkstreamCas(record, revision)) {
    throw new Error('Workstream changed while saving its liaison.')
  }
}

/**
 * Turns the liaison on or off. Starting or stopping its agent takes seconds, so the outcome is
 * merged into a fresh record, and an agent that can't be recorded there is stopped.
 */
export async function setWorkstreamLiaison(
  db: WorkstreamsDb,
  sessions: Context['sessions'] | undefined,
  nowMs: () => number,
  input: LiaisonToggle
): Promise<LiaisonToggleResult> {
  const ws = db.getWorkstream(input.projectKey, input.workstreamId)
  if (!ws) {
    return { ok: false, code: 'not_found', reason: 'Workstream not found.' }
  }
  return input.enabled
    ? enableLiaison(db, sessions, nowMs, input, ws)
    : disableLiaison(db, sessions, nowMs, input, ws)
}

async function enableLiaison(
  db: WorkstreamsDb,
  sessions: Context['sessions'] | undefined,
  nowMs: () => number,
  input: LiaisonToggle,
  ws: WorkstreamRecord
): Promise<LiaisonToggleResult> {
  if (isClosed(ws)) {
    return NOT_ACTIVE
  }
  // saved before the agent starts, so turning it off meanwhile is not undone.
  if (!ws.liaisonEnabled) {
    ws.liaisonEnabled = true
    saveLiaison(db, nowMs, ws)
  }
  if (ws.liaisonSessionId || !sessions || !ws.homeWorkspaceId) {
    return { ok: true, workstream: ws }
  }
  const launched = await sessions.launch({
    // Why the revision: overlapping requests share one launch, while a later one starts afresh.
    operationId: `liaison:${ws.id}:${ws.revision}`,
    projectKey: ws.projectKey,
    workspaceId: ws.homeWorkspaceId,
    hostId: ws.ownerHostId,
    agent: ws.liaisonAgent,
    model: ws.liaisonModel,
    title: `${ws.name} · Liaison`,
    systemPrompt: buildLiaisonPreamble(ws)
  })
  if (launched.status === 'refused') {
    db.transaction(() => {
      const record = db.getWorkstream(ws.projectKey, ws.id)
      if (record?.liaisonEnabled && !record.liaisonSessionId && !isClosed(record)) {
        record.liaisonEnabled = false
        saveLiaison(db, nowMs, record)
      }
    })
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
  if (!current || !isRecorded(current)) {
    await sessions.stop({
      operationId: `${input.operationId}:liaison-unrecorded`,
      projectKey: ws.projectKey,
      sessionId: launched.sessionId
    })
  }
  return current ? { ok: true, workstream: current } : NOT_ACTIVE
}

async function disableLiaison(
  db: WorkstreamsDb,
  sessions: Context['sessions'] | undefined,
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
