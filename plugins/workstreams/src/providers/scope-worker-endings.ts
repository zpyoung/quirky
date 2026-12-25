import type { Context } from '@quirky/plugin-sdk'
import { withinSyncDeadline } from '../domain/workstream-sync-deadline'
import type { WorkstreamRecord, WorkstreamSessionRecord } from '../domain/workstream-types'
import { sha256Hex, type WorkstreamsDb } from '../store/workstreams-db'
import { liveWorkers, wasWorkerStopAsked } from './scope-worker-stop'

/** However many workers there are, one pass asks about this many and the next pass goes on. */
const CHECKS_PER_PASS = 16
/** Just under one pass of the sync job, so two passes always count as two. */
const PROOF_GAP_MS = 45_000

type ScopeWorker = {
  projectKey: string
  scopeId: string
  sessionId: string
  /** When it first read as ended, if no check since then has cleared it. */
  suspectedAt: number | null
}

function suspicionId(sessionId: string): string {
  return `scope.worker-ending:${sessionId}`
}

/** Fixed per session, so the unique event column keeps a second one out. */
function endedEventId({ projectKey }: WorkstreamRecord, sessionId: string): string {
  return `ev_worker-ended_${sha256Hex(JSON.stringify([projectKey, sessionId])).slice(0, 32)}`
}

/**
 * The workers a consumer started under the lease it still holds, unless a stop was asked or they were
 * already reported. A released lease or a closed scope has none, so nobody is told to replace their workers.
 */
function openScopeWorkers(db: WorkstreamsDb, ws: WorkstreamRecord): WorkstreamSessionRecord[] {
  const lease = ws.status === 'active' ? db.getHeldLease(ws.id) : null
  // the host reads an agent on another host as ended because it cannot see it.
  const local = liveWorkers(ws).filter(({ hostId }) => hostId === 'local')
  if (lease?.lifecycleEpoch !== ws.lifecycleEpoch || local.length === 0) {
    return []
  }
  const started = db.listScopeWorkerSessions(ws.projectKey, lease.acquiredAt)
  const workers = new Map(local.map((worker) => [worker.sessionId, worker]))
  return [...workers.values()].filter(
    ({ sessionId }) =>
      started.has(sessionId) &&
      !wasWorkerStopAsked(db, ws.projectKey, sessionId) &&
      !db.hasScopeEvent(endedEventId(ws, sessionId))
  )
}

/** Picks the workers this pass asks about: suspected ones first, then on from the last pass. */
export function nextScopeWorkerChecks(
  db: WorkstreamsDb,
  projectKeys: readonly string[],
  lastSessionId: string | null
): { workers: ScopeWorker[]; lastSessionId: string | null } {
  const open = projectKeys
    .flatMap((projectKey) =>
      db.listWorkstreams(projectKey, { includeRestricted: true }).flatMap((ws) =>
        openScopeWorkers(db, ws).map(({ sessionId }): ScopeWorker => ({
          projectKey,
          scopeId: ws.id,
          sessionId,
          suspectedAt: db.getReceipt(projectKey, suspicionId(sessionId))?.createdAt ?? null
        }))
      )
    )
    .sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  const isNext = ({ sessionId }: ScopeWorker) =>
    lastSessionId === null || sessionId.localeCompare(lastSessionId) > 0
  const unsuspected = open.filter(({ suspectedAt }) => suspectedAt === null)
  const workers = [
    ...open.filter(({ suspectedAt }) => suspectedAt !== null),
    ...unsuspected.filter(isNext),
    ...unsuspected.filter((worker) => !isNext(worker))
  ].slice(0, CHECKS_PER_PASS)
  const last = workers.at(-1)
  return { workers, lastSessionId: last?.suspectedAt === null ? last.sessionId : lastSessionId }
}

function settleCheck(
  db: WorkstreamsDb,
  { projectKey, scopeId, sessionId }: ScopeWorker,
  hasEnded: boolean,
  now: number
): void {
  db.transaction(() => {
    if (!hasEnded) {
      db.deleteReceipt(projectKey, suspicionId(sessionId))
      return
    }
    // read again: it can be stopped or its lease released while the host answers.
    const ws = db.getWorkstream(projectKey, scopeId)
    const worker = ws && openScopeWorkers(db, ws).find((open) => open.sessionId === sessionId)
    if (!worker) {
      return
    }
    const suspicion = db.getReceipt(projectKey, suspicionId(sessionId))
    if (!suspicion) {
      db.saveReceipt(projectKey, suspicionId(sessionId), 'scope.worker-ending', {}, now)
      return
    }
    if (now - suspicion.createdAt < PROOF_GAP_MS) {
      return
    }
    db.appendScopeEvent(
      projectKey,
      scopeId,
      {
        eventId: endedEventId(ws, sessionId),
        scopeId,
        lifecycleEpoch: ws.lifecycleEpoch,
        membershipRevision: ws.membershipRevision,
        at: new Date(now).toISOString(),
        kind: 'scope.worker.ended',
        sessionId,
        memberKey: worker.memberKey,
        // the closest v1 has to "gone, and nobody here asked it to stop".
        outcome: 'crashed',
        summary:
          'The agent session is gone. Workstreams did not stop it and cannot tell why it ended.'
      },
      now
    )
    db.deleteReceipt(projectKey, suspicionId(sessionId))
  })
}

/**
 * Records `scope.worker.ended` for workers that are proven gone: two checks in a row, in separate
 * passes, read `ended`. One is not enough, because a chat reads as ended while it is still closing
 * and a terminal does until the host has found it again after a restart. Any other answer, or none,
 * starts over. `missing` only says that the host has no record of the launch.
 */
export async function recordEndedScopeWorkers(
  db: WorkstreamsDb,
  sessions: Pick<Context['sessions'], 'inspect'>,
  workers: readonly ScopeWorker[],
  deadline: number
): Promise<void> {
  if (Date.now() >= deadline) {
    return
  }
  // all at once, so workers that never answer cannot use up the pass before the others are asked.
  await Promise.all(
    workers.map(async (worker) => {
      const { projectKey, sessionId, suspectedAt } = worker
      const answer = await withinSyncDeadline(deadline, () =>
        sessions.inspect({ projectKey, sessionId })
      ).catch(() => null)
      // opening its terminal resumes a sleeping agent, so a replacement would be a second one.
      const hasEnded = answer?.found === true && answer.state === 'ended' && !answer.asleep
      if (hasEnded || suspectedAt !== null) {
        settleCheck(db, worker, hasEnded, Date.now())
      }
    })
  )
}
