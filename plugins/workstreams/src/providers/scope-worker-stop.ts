import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { withinSyncDeadline } from '../domain/workstream-sync-deadline'
import type { WorkstreamRecord, WorkstreamSessionRecord } from '../domain/workstream-types'
import type { WorkstreamsDb } from '../store/workstreams-db'

const OWED_STOP = 'scope.stopWorker.owed'
const owedStop = z.object({ sessionId: z.string() })

export function liveWorkers(ws: WorkstreamRecord): WorkstreamSessionRecord[] {
  return ws.sessions.filter((s) => s.role === 'worker' && !s.stoppedAt)
}

const stopAskedId = (sessionId: string) => `scope.stopWorker.asked:${sessionId}`

/** Saved before the first ask, so an agent whose stop was never confirmed can't read as lost. */
export function noteWorkerStopAsked(
  db: WorkstreamsDb,
  projectKey: string,
  sessionId: string,
  now: number
): void {
  db.saveReceipt(projectKey, stopAskedId(sessionId), 'scope.stopWorker.asked', {}, now)
}

export function wasWorkerStopAsked(
  db: WorkstreamsDb,
  projectKey: string,
  sessionId: string
): boolean {
  return db.getReceipt(projectKey, stopAskedId(sessionId)) !== null
}

const unanswered = new Map<string, ReturnType<Context['sessions']['stop']>>()

/** Joins a stop still waiting: an older host answers a second one `stopped` before the first ends. */
export function requestWorkerStop(
  sessions: Pick<Context['sessions'], 'stop'>,
  input: Parameters<Context['sessions']['stop']>[0]
): ReturnType<Context['sessions']['stop']> {
  const key = `${input.projectKey}:${input.sessionId}`
  let pending = unanswered.get(key)
  if (!pending) {
    pending = sessions.stop(input).finally(() => unanswered.delete(key))
    unanswered.set(key, pending)
  }
  return pending
}

/** True only when the host answered that the session no longer runs. */
export async function stopWorkerSession(
  sessions: Pick<Context['sessions'], 'stop'>,
  projectKey: string,
  sessionId: string,
  operationId: string,
  deadline?: number
): Promise<boolean> {
  try {
    const answer = await withinSyncDeadline(deadline, () =>
      requestWorkerStop(sessions, { operationId, projectKey, sessionId })
    )
    return answer?.status === 'stopped' || answer?.status === 'not_found'
  } catch (error) {
    console.error('Could not stop a Workstream agent', sessionId, error)
    return false
  }
}

export function markWorkersStopped(
  db: WorkstreamsDb,
  projectKey: string,
  scopeId: string,
  ended: ReadonlySet<string>,
  now: number
): void {
  db.transaction(() => {
    const latest = db.getWorkstream(projectKey, scopeId)
    if (!latest) {
      return
    }
    const prevRev = latest.revision
    for (const session of latest.sessions) {
      if (ended.has(session.sessionId)) {
        session.stoppedAt ??= new Date(now).toISOString()
      }
    }
    latest.revision += 1
    latest.updatedAt = now
    if (!db.updateWorkstreamCas(latest, prevRev)) {
      throw new Error('workstream_revision_conflict')
    }
  })
}

/** Saves a stop that nothing else would ask for again, until `retryOwedWorkerStops` proves it. */
export function oweWorkerStop(
  db: WorkstreamsDb,
  projectKey: string,
  sessionId: string,
  now: number
): void {
  db.saveReceipt(projectKey, `${OWED_STOP}:${sessionId}`, OWED_STOP, { sessionId }, now)
}

export function settleOwedWorkerStop(
  db: WorkstreamsDb,
  projectKey: string,
  sessionId: string
): void {
  db.deleteReceipt(projectKey, `${OWED_STOP}:${sessionId}`)
}

export async function retryOwedWorkerStops(
  db: WorkstreamsDb,
  sessions: Pick<Context['sessions'], 'stop'>,
  projectKey: string,
  deadline: number,
  nowMs: () => number = () => Date.now()
): Promise<void> {
  for (const receipt of db.listReceipts(projectKey, OWED_STOP)) {
    if (Date.now() >= deadline) {
      return
    }
    const { sessionId } = owedStop.parse(receipt.result)
    // a Workstream that has since taken the agent on owns it now.
    if (db.hasLiveWorker(sessionId)) {
      settleOwedWorkerStop(db, projectKey, sessionId)
      continue
    }
    const stopped = await stopWorkerSession(
      sessions,
      projectKey,
      sessionId,
      `scope-stop-owed:${sessionId}`.slice(0, 128),
      Math.min(deadline, Date.now() + 3_000)
    )
    db.transaction(() => {
      settleOwedWorkerStop(db, projectKey, sessionId)
      // saved again at the back of the line, so one that keeps failing can't hold up the rest.
      if (!stopped) {
        oweWorkerStop(db, projectKey, sessionId, nowMs())
      }
    })
  }
}
