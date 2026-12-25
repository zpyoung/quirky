import { getHeapStatistics } from 'node:v8'
import type { CreateArm, SubscriptionArm } from '../arms/subscription-arm.ts'
import { CommittedRunStore } from '../workload/committed-run-store.ts'
import {
  BASE_TIME,
  PROJECT_A,
  PROJECT_B,
  TENANT_MARKERS,
  type ObserverFault,
  type RunHistoryWorkload,
  type StageCommit,
  type UsageCommit
} from '../workload/run-history-workload.ts'
import { SimulatedLink } from './observer-link.ts'
import { ObserverRecord, type CommitLogEntry, type ObserverMeasurement } from './observer-record.ts'
import { OBSERVERS } from './observers.ts'
import { VirtualClock } from './virtual-clock.ts'

const HEAP_SAMPLE_EVENTS = 8
/** Long polls never finish by themselves, so an idle minute after the last change is part of the cost. */
const IDLE_TAIL_MS = 60_000
/** Longer than one waiting call and then the host's lease, which end a connection that just vanished. */
export const VANISHED_OBSERVER_MS = 75_000

export type ReplayMeasurement = {
  /** Process CPU for the whole replay less the store's own commits. */
  cpuMs: number
  commitCpuMs: number
  peakHeapBytes: number
  retainedHeapBytes: number
  hostReads: number
  events: number
  /** Subscriptions still held, and timers still set, once every observer closed. */
  leakedSubscriptions: number
  leakedTimers: number
  observers: ObserverMeasurement[]
}

export type ReplayEnd = {
  arm: SubscriptionArm
  store: CommittedRunStore
  records: ObserverRecord[]
  stageCommits: StageCommit[]
  deepestQueue: number
}

export type ReplayOptions = {
  /** Scans payloads and queues, which costs CPU, so timed trials leave it off. */
  checked: boolean
  /** Runs after the last event, while every surviving observer is still connected. */
  finished?: (end: ReplayEnd) => void
}

const usedHeap = () => getHeapStatistics().used_heap_size

function collectedHeap(): number {
  if (!globalThis.gc) {
    throw new Error('Run trials with --expose-gc')
  }
  globalThis.gc()
  globalThis.gc()
  return usedHeap()
}

const cpuMillis = (usage: NodeJS.CpuUsage) => (usage.user + usage.system) / 1000

export function replayWorkload(
  workload: RunHistoryWorkload,
  createArm: CreateArm,
  options: ReplayOptions
): Promise<ReplayMeasurement> {
  const clock = new VirtualClock(BASE_TIME)
  return clock.control(() => replayOn(clock, workload, createArm, options))
}

async function replayOn(
  clock: VirtualClock,
  workload: RunHistoryWorkload,
  createArm: CreateArm,
  options: ReplayOptions
): Promise<ReplayMeasurement> {
  const store = new CommittedRunStore(workload.seedRuns)
  const grants = new Map(OBSERVERS.map((entry) => [entry.observerId, entry.projectKey]))
  const commitLogs: Record<string, CommitLogEntry[]> = { [PROJECT_A]: [], [PROJECT_B]: [] }
  const stageCommits: StageCommit[] = []
  let commitCpuMs = 0
  let events = 0
  let deepestQueue = 0

  const baseHeap = collectedHeap()
  let peakHeap = baseHeap
  const cpuStart = process.cpuUsage()

  const arm = createArm({
    reads: store,
    granted: (observerId, projectKey) => grants.get(observerId) === projectKey
  })
  const records = OBSERVERS.map(
    (definition) =>
      new ObserverRecord(
        definition,
        arm.observe(definition),
        commitLogs[definition.projectKey],
        () => clock.now,
        options.checked
          ? TENANT_MARKERS[definition.projectKey === PROJECT_A ? PROJECT_B : PROJECT_A]
          : null,
        arm.followsVisibleRun ? definition.selectedRunId : null
      )
  )

  const connect = (record: ObserverRecord, reconnecting: boolean) => {
    const link = new SimulatedLink(clock, record.definition.profile, record)
    record.connected(link, reconnecting)
    record.observer.connect(link)
  }

  const commit = (change: StageCommit | UsageCommit, at: number) => {
    const storeCpu = process.cpuUsage()
    const applied = store.apply(change)
    commitCpuMs += cpuMillis(process.cpuUsage(storeCpu))
    const entry = { at, runId: change.runId, hostMs: 0 }
    commitLogs[change.projectKey].push(entry)
    if (change.kind === 'stage') {
      stageCommits.push(change)
    }
    const started = performance.now()
    arm.committed({ projectKey: change.projectKey, runId: change.runId, ...applied })
    entry.hostMs = performance.now() - started
  }

  const fail = (fault: ObserverFault) => {
    if (fault.kind === 'expire-cursors') {
      arm.expireCursors(fault.projectKey)
      return
    }
    const record = records.find((entry) => entry.definition.observerId === fault.observerId)
    if (!record) {
      throw new Error(`Unknown observer ${fault.observerId}`)
    }
    if (fault.kind === 'reconnect') {
      connect(record, true)
      return
    }
    if (fault.kind === 'revoke') {
      grants.delete(fault.observerId)
      record.observer.revoke()
    } else {
      record.observer.disconnect()
    }
    record.disconnected()
  }

  let lastChangeAt = 0
  for (const { at, event } of workload.timeline) {
    lastChangeAt = Math.max(lastChangeAt, at)
    clock.schedule(at, () =>
      event.kind === 'stage' || event.kind === 'usage' ? commit(event, at) : fail(event)
    )
  }
  for (const record of records) {
    connect(record, false)
  }
  await clock.run(() => {
    events += 1
    if (events % HEAP_SAMPLE_EVENTS === 0) {
      peakHeap = Math.max(peakHeap, usedHeap())
    }
    if (options.checked) {
      for (const record of records) {
        deepestQueue = Math.max(deepestQueue, record.observer.queued())
      }
    }
  }, lastChangeAt + IDLE_TAIL_MS)
  const cpuMs = cpuMillis(process.cpuUsage(cpuStart)) - commitCpuMs
  const retainedHeapBytes = collectedHeap() - baseHeap
  const hostReads = store.readCount

  options.finished?.({ arm, store, records, stageCommits, deepestQueue })

  for (const record of records) {
    record.observer.disconnect()
    record.disconnected()
  }
  await clock.run(() => {}, clock.now + VANISHED_OBSERVER_MS)
  store.close()
  return {
    cpuMs,
    commitCpuMs,
    peakHeapBytes: peakHeap - baseHeap,
    retainedHeapBytes,
    hostReads,
    events,
    leakedSubscriptions: arm.retained(),
    leakedTimers: clock.pending,
    observers: records.map((record) => record.measurement)
  }
}
