import type { ExportedRunSummary } from '../../../../../plugins/pipelines/src/contracts/pipelines-exports-v1'
import type {
  ResourceProviderFrame,
  ResourceProviderRequest
} from '../../../../../src/packages/plugin-sdk/live-resources'
import type {
  CreateArm,
  ObserverRequest,
  ProjectCommit,
  RunDetail,
  RunReads
} from '../arms/subscription-arm.ts'
import { SimulatedLink, type LinkMeter } from '../simulation/observer-link.ts'
import { VANISHED_OBSERVER_MS } from '../simulation/replay.ts'
import { VirtualClock } from '../simulation/virtual-clock.ts'
import { BASE_TIME } from '../workload/run-history-workload.ts'
import { authoritativeView, viewProblem, type Check } from './replay-checks.ts'

const PROJECT = 'project:flood'
const FLOOD_RUNS = 50
const FLOOD_CHANGES = 12_000
/** Ample time for a stalled reader to receive everything that it missed. */
const CATCH_UP_MS = 30_000
const LINK = { roundTripMs: 10, downlinkBytesPerMs: 10_000, readDelayMs: 0 }
const SILENT_METER: LinkMeter = {
  downloaded() {},
  uploaded() {},
  rendered() {},
  sentAfterClose() {}
}

/** Pure state, so 12,000 changes cost no database work. */
class FloodReads implements RunReads {
  #sequence = 0
  readonly #changes = Array.from({ length: FLOOD_RUNS }, () => 0)

  change(): ProjectCommit {
    const index = this.#sequence % FLOOD_RUNS
    this.#sequence += 1
    this.#changes[index] += 1
    const runId = `flood-run-${index}`
    const changes = [
      { projectKey: PROJECT, runId, ordinal: 0, items: 0, hasProgress: true, hasCost: false }
    ]
    return { projectKey: PROJECT, runId, sequence: this.#sequence, changes }
  }

  sequence(): number {
    return this.#sequence
  }

  listPage() {
    return { runs: this.#changes.map((_, index) => this.#summary(index)), cursor: null }
  }

  summary(_projectKey: string, runId: string): ExportedRunSummary {
    return this.#summary(Number(runId.slice('flood-run-'.length)))
  }

  live(projectKey: string, { key, schema, since }: ResourceProviderRequest): ResourceProviderFrame {
    const { run, stages } = this.detail(projectKey, key)
    const { coverage: _coverage, ...summary } = run
    const cursor = { schema, epoch: 'flood', revision: run.revision }
    const records = [
      { id: 'run', value: summary },
      ...stages.map(({ stageId, name, status, attempts, round, gates, checks, cost }, ordinal) => {
        const totals = { gates: gates.length, checks: checks.length, sessions: 0, decisions: 0 }
        const value = { stageId, name, ordinal, status, attempts, round, totals, cost }
        return { id: `stage.${ordinal}`, value }
      })
    ]
    const condition = {
      freshness: { observedAt: Date.now(), staleAt: null },
      coverage: { state: 'complete' as const, missing: [] },
      health: { state: 'healthy' as const, reason: null }
    }
    return since
      ? {
          ...condition,
          kind: 'change',
          base: since.revision,
          cursor,
          changed: since.revision < run.revision ? records : [],
          removed: []
        }
      : { ...condition, kind: 'snapshot', reset: null, cursor, records }
  }

  detail(projectKey: string, runId: string): RunDetail {
    const run = this.summary(projectKey, runId)
    const changes = run.revision - 1
    return {
      run,
      stages: [
        {
          stageId: 'build',
          name: 'build',
          status: 'checking-gate',
          attempts: changes,
          round: 1,
          openedAt: run.startedAt,
          finishedAt: null,
          cost: run.cost,
          gates: ['checks-pass'],
          moreGates: false,
          checks: Array.from({ length: (changes % 12) + 1 }, (_, attempt) => ({
            memberKey: 'flood/api',
            outcome: attempt % 2 === 0 ? ('verified' as const) : ('failed' as const),
            attempt,
            round: Math.floor(changes / 12),
            at: run.updatedAt,
            diagnostic: `case ${attempt} of round ${Math.floor(changes / 12)}`
          })),
          sessions: [],
          decisions: []
        }
      ]
    }
  }

  #summary(index: number): ExportedRunSummary {
    const changes = this.#changes[index]
    return {
      runId: `flood-run-${index}`,
      scopeId: `flood-scope-${index}`,
      pipelineId: 'feature',
      pipelineName: 'Flood',
      oneOff: false,
      status: 'running',
      currentStageId: 'build',
      definition: { kind: 'snapshot', id: 'feature', revision: 1, digest: '0'.repeat(64) },
      revision: changes + 1,
      startedAt: '2026-01-05T09:00:00.000Z',
      updatedAt: new Date(Date.UTC(2026, 0, 5, 9) + changes * 1000).toISOString(),
      finishedAt: null,
      archivedAt: null,
      coverage: 'complete',
      cost: { currency: 'USD', micros: String(1000 + changes * 7), quality: 'reported' }
    }
  }
}

const observerOf = (observerId: string): ObserverRequest => ({
  observerId,
  projectKey: PROJECT,
  selectedRunId: 'flood-run-0',
  caller: { kind: 'desktop', subject: observerId }
})

type StalledLinkResult = { checks: Check[]; deepestQueue: number; queueLimit: number }

export function checkStalledLink(createArm: CreateArm): Promise<StalledLinkResult> {
  const clock = new VirtualClock(BASE_TIME)
  return clock.control(() => floodObserver(clock, createArm))
}

async function floodObserver(
  clock: VirtualClock,
  createArm: CreateArm
): Promise<StalledLinkResult> {
  const reads = new FloodReads()
  const arm = createArm({ reads, granted: (observerId) => observerId === 'granted' })
  const denied = arm.observe(observerOf('denied'))
  let refusal = 'connected without a grant'
  try {
    denied.connect(new SimulatedLink(clock, LINK, SILENT_METER))
  } catch (error) {
    refusal = error instanceof Error ? error.message : String(error)
  }

  const observer = arm.observe(observerOf('granted'))
  const link = new SimulatedLink(clock, LINK, SILENT_METER)
  observer.connect(link)
  await clock.run(() => {}, CATCH_UP_MS)

  // Only what is due at once runs, so the frame in flight never arrives.
  let deepestQueue = 0
  for (let index = 0; index < FLOOD_CHANGES; index += 1) {
    arm.committed(reads.change())
    deepestQueue = Math.max(deepestQueue, observer.queued())
    if (index % 500 === 0) {
      await clock.run(() => {}, clock.now)
    }
  }
  await clock.run(() => {}, clock.now + CATCH_UP_MS)
  const problem = viewProblem(
    observer.view(),
    authoritativeView(reads, PROJECT, 'flood-run-0'),
    arm.followsVisibleRun
  )
  observer.disconnect()
  link.close()
  await clock.run(() => {}, clock.now + VANISHED_OBSERVER_MS)

  return {
    deepestQueue,
    queueLimit: arm.queueLimit,
    checks: [
      {
        name: 'an observer without a grant is refused',
        passed: refusal === 'scope_denied' && Object.keys(denied.view().runs).length === 0,
        detail: refusal
      },
      {
        name: 'a stalled link stays bounded',
        passed: deepestQueue > 0 && deepestQueue <= arm.queueLimit,
        detail: `${deepestQueue} queued after ${FLOOD_CHANGES} changes, limit ${arm.queueLimit}`
      },
      {
        name: 'a stalled link catches up',
        passed: problem === null,
        detail: problem ?? ''
      },
      {
        name: 'closing a stalled observer leaves nothing',
        passed: arm.retained() === 0 && clock.pending === 0,
        detail: `${arm.retained()} subscriptions and ${clock.pending} timers left`
      }
    ]
  }
}
