import type { WorkstreamStalledWorker } from '../../../shared/fork-workstreams/workstream-types'
import type { OrchestrationDb } from './db'
import {
  reportWorkerTurnStop,
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

const MODEL_WAIT_MS = 10 * 60_000
const TOOL_WAIT_MS = 20 * 60_000
const PROBE_MS = 30_000
type WorkerStall = {
  dispatchId: string
  handle: string
  since: number
  runId?: string
  paneKey: string | null
  sessionId?: string
}
const stallsByDb = new WeakMap<OrchestrationDb, Map<string, WorkerStall>>()
const stallListeners = new Set<(db: OrchestrationDb, runId: string) => void>()

export function onWorkerStallChange(
  listener: (db: OrchestrationDb, runId: string) => void
): () => void {
  stallListeners.add(listener)
  return () => {
    stallListeners.delete(listener)
  }
}

function notifyStallChanged(db: OrchestrationDb, runId: string | undefined): void {
  if (runId) {
    for (const listener of stallListeners) {
      listener(db, runId)
    }
  }
}

export function readWorkerStall(db: OrchestrationDb, dispatchId: string): WorkerStall | undefined {
  const stall = stallsByDb.get(db)?.get(dispatchId)
  if (!stall || !stall.runId) {
    return stall
  }
  const dispatch = db.getDispatchContextById(dispatchId)
  return dispatch?.status === 'dispatched' || dispatch?.status === 'pending' ? stall : undefined
}

export function listStalledWorkers(db: OrchestrationDb, runId: string): WorkstreamStalledWorker[] {
  const workers: WorkstreamStalledWorker[] = []
  const now = Date.now()
  for (const stall of stallsByDb.get(db)?.values() ?? []) {
    if (stall.runId === runId && readWorkerStall(db, stall.dispatchId)) {
      workers.push({
        dispatchId: stall.dispatchId,
        handle: stall.handle,
        paneKey: stall.paneKey,
        ...(stall.sessionId ? { sessionId: stall.sessionId } : {}),
        quietMinutes: Math.floor((now - stall.since) / 60_000)
      })
    }
  }
  return workers
}

type TurnSample = {
  db: OrchestrationDb
  target: WorkerTurnStopDispatch
  handle: string
  turnKey: string
  progress: string | number
  inTool?: boolean
  /** A structured worker has no public renderer pane matching its dispatch. */
  sessionId?: string
}

type Reader = () => TurnSample | null | undefined | Promise<TurnSample | null | undefined>
type Watch = {
  timer?: ReturnType<typeof setTimeout>
  sample?: TurnSample
  since: number
  clearStall?: () => void
}

/** Observe only working workers, using their exact turn and transcript, not PTY redraws or mail. */
export class WorkerStallWatch {
  private readonly watches = new Map<string, Watch>()

  constructor(private readonly deps: WorkerTurnStopReportDeps) {}

  observe(key: string, read: Reader | null): void {
    const existing = this.watches.get(key)
    if (!read) {
      if (existing) {
        clearTimeout(existing.timer)
        existing.clearStall?.()
        this.watches.delete(key)
      }
      return
    }
    if (!existing) {
      const watch: Watch = { since: Date.now() }
      this.watches.set(key, watch)
      this.schedule(key, watch, read, 0)
    }
  }

  private schedule(key: string, watch: Watch, read: Reader, delay: number): void {
    watch.timer = setTimeout(() => void this.probe(key, watch, read), delay)
    watch.timer.unref?.()
  }

  private async probe(key: string, watch: Watch, read: Reader): Promise<void> {
    let sample: TurnSample | null | undefined
    try {
      sample = await read()
    } catch (error) {
      console.warn('[orchestration] worker transcript probe failed', error)
      sample = null
    }
    if (this.watches.get(key) !== watch) {
      return
    }
    if (sample === undefined) {
      this.observe(key, null)
      return
    }
    const now = Date.now()
    const previous = watch.sample
    const dispatchId = sample && workerTurnStopDispatchId(sample.target)
    if (
      !sample ||
      !previous ||
      sample.db !== previous.db ||
      dispatchId !== workerTurnStopDispatchId(previous.target) ||
      sample.turnKey !== previous.turnKey ||
      sample.progress !== previous.progress ||
      sample.inTool !== previous.inTool
    ) {
      watch.clearStall?.()
      watch.clearStall = undefined
      watch.since = now
    }
    watch.sample = sample ?? undefined
    if (sample && dispatchId && !watch.clearStall) {
      const wait = sample.inTool ? TOOL_WAIT_MS : MODEL_WAIT_MS
      if (now - watch.since >= wait && !this.deps.isWaitingForMail(`dispatch:${dispatchId}`)) {
        this.publish(sample, dispatchId, watch)
      }
    }
    this.schedule(key, watch, read, PROBE_MS)
  }

  private publish(sample: TurnSample, dispatchId: string, watch: Watch): void {
    const { db, target } = sample
    const dispatch = target.kind === 'local' ? target.dispatch : null
    const stall: WorkerStall = {
      dispatchId,
      handle: sample.handle,
      since: watch.since,
      paneKey: sample.sessionId ? null : (dispatch?.assignee_pane_key ?? null),
      ...(sample.sessionId ? { sessionId: sample.sessionId } : {}),
      ...(dispatch ? { runId: dispatch.run_id } : {})
    }
    let stalls = stallsByDb.get(db)
    if (!stalls) {
      stalls = new Map()
      stallsByDb.set(db, stalls)
    }
    stalls.set(dispatchId, stall)
    watch.clearStall = () => {
      if (stalls.get(dispatchId) === stall) {
        stalls.delete(dispatchId)
        notifyStallChanged(db, stall.runId)
      }
    }
    notifyStallChanged(db, stall.runId)
    // The workstream supervisor wakes the Run; helper dispatches still owe their creator a report.
    if (dispatch && db.getRun(dispatch.run_id)?.workstream_id && !dispatch.creator_dispatch_id) {
      return
    }
    reportWorkerTurnStop(
      db,
      target,
      {
        from: sample.handle,
        stopKey: `stall:${sample.turnKey}:${sample.progress}`,
        reason: 'stalled',
        lastOutput: undefined
      },
      this.deps
    )
  }
}
