import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  describeChildTasks,
  foldChildTasks,
  type ChildTaskEvent,
  type ChildTaskTree
} from '../../packages/plugin-sdk/child-tasks'
import {
  PARALLEL_ATTEMPT_FIXTURES,
  type ParallelAttemptEvent
} from '../../packages/plugin-sdk/parallel-attempt-fixtures'
import { raceOf } from '../../shared/fork-loops/adaptive-loop.test-fixture'
import {
  OBJECTIVE_METRIC_ID,
  raceMetrics,
  type AdaptiveLoopConfig
} from '../../shared/fork-loops/adaptive-objective'
import type { ObservationValue } from '../../shared/fork-loops/adaptive-observation'
import type { RaceMeasurement, RaceWorkerState } from '../../shared/fork-loops/loop-race'
import {
  countsMeasurement,
  distinctResults,
  nextWaveParent,
  submissionOf
} from '../../shared/fork-loops/loop-race-results'
import { loopBudgetSummary } from './loop-budget-accounting'
import { LoopBudgetLedger } from './loop-budget-ledger'
import { LoopBudgetStore } from './loop-budget-store'
import { LoopDatabase } from './loop-database'
import { judgeRace } from './loop-race-judgement'
import type { RaceContents, RaceStart, StoredRaceWorker } from './loop-race-records'
import { LoopRaceStore } from './loop-race-store'
import { contentsKey } from './loop-race-tree'
import { LoopStore } from './loop-store'

const LOOP = 'loop-1'
const RACE = 'race-1'
const START_CHECKPOINT = 0

const adaptive: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'improve',
    metric: { command: 'cat size.txt', timeoutSeconds: 60, unit: 'KB', confirmReadings: 1 },
    direction: 'decrease',
    minimumChange: 1
  },
  constraints: [
    { id: 'checks', probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 60 } }
  ]
}
const VERDICTS = {
  passed: { kind: 'pass' },
  failed: { kind: 'fail' },
  unknown: { kind: 'unknown', reason: 'the check never ran' }
} as const satisfies Record<string, ObservationValue>

const filesOf = (content: string): RaceContents => ({ tree: content, outputs: null })

function measured(content: string, kilobytes: number, checks: ObservationValue): RaceMeasurement {
  const [size] = raceMetrics(adaptive.objective)
  const values: [string, ObservationValue][] = [
    [size?.id ?? OBJECTIVE_METRIC_ID, { kind: 'reading', value: kilobytes, unit: 'KB' }],
    ['checks', checks]
  ]
  return {
    observations: values.map(([signalId, value], index) => ({
      seq: index + 1,
      round: 1,
      at: 1000,
      iteration: null,
      scope: `race:${RACE}`,
      objectiveRevision: 1,
      signalId,
      source: { kind: signalId === 'checks' ? 'command' : 'metric', subject: signalId },
      input: contentsKey(filesOf(content)),
      value,
      reliability: 'deterministic',
      evidence: ['environment:here'],
      outputTail: null
    })),
    doubts: [],
    elapsedMs: 1
  }
}

const cleanUp: (() => void)[] = []
afterEach(() => cleanUp.splice(0).forEach((undo) => undo()))

/** The host's own stores on a database file. Every event is played by another process. */
class StoredReplay {
  private readonly directory = mkdtempSync(join(tmpdir(), 'loop-race-fixtures-'))
  private readonly lanes: string[]
  private readonly start: RaceStart

  constructor(startContent: string, events: readonly ParallelAttemptEvent[]) {
    cleanUp.push(() => rmSync(this.directory, { recursive: true, force: true }))
    const reserved = events.filter((event) => event.type === 'reserved')
    this.lanes = reserved.map(({ attempt }) => attempt)
    this.start = {
      checkpoint: START_CHECKPOINT,
      contents: filesOf(startContent),
      head: 'head',
      objective: { revision: 1, since: {} },
      adaptive,
      environment: 'here',
      protectedPaths: [],
      prompt: 'go',
      inputs: null,
      copies: null,
      queueItemId: null,
      setup: 'none'
    }
    const boundMicros = Math.max(...reserved.map((event) => event.boundMicros))
    // the settings want waves of one size, which not every case has, so the rows alone name them
    const config = raceOf(reserved.length, { workerCostUsd: boundMicros / 1e6 })
    this.asHost(({ loops, races, ledger }) => {
      loops.insertLoop({
        id: LOOP,
        worktreeId: 'wt-1',
        workspaceKind: 'git',
        executionHostId: 'local',
        name: 'Shrink',
        slug: 'shrink-1',
        agent: 'claude',
        preset: 'until-done',
        state: 'paused',
        config: {
          promptSource: { kind: 'repeat', body: 'go' },
          pacing: { kind: 'on-idle' },
          sessionPolicy: 'continue',
          done: {},
          caps: { maxCostUsd: 0.001 },
          noProgress: false,
          checkpointCommits: false,
          askBeforeNext: false,
          resumeAtLimitReset: false,
          adaptive,
          race: config
        }
      })
      races.atomically(() => {
        const race = races.create(LOOP, {
          id: RACE,
          config,
          purpose: 'compare',
          trigger: 'person',
          compareWith: null
        })
        const held = ledger.reserveRace(LOOP, { raceId: RACE, race: config })
        if (!held.ok) {
          throw new Error(`refused: ${held.refusal}`)
        }
        races.addWorkers(
          RACE,
          reserved.map(({ wave }, index) => ({
            lane: index + 1,
            wave,
            opId: held.opIds[index] ?? '',
            asked: config.approaches[index] ?? { agent: 'claude', model: null, effort: null }
          }))
        )
        races.move(race, 'running', {
          start: this.start,
          startMeasured: measured(startContent, 100, VERDICTS.passed)
        })
      })
    })
  }

  asHost<T>(
    act: (host: {
      loops: LoopStore
      races: LoopRaceStore
      ledger: LoopBudgetLedger
      worker(attempt: string): StoredRaceWorker
    }) => T
  ): T {
    const database = new LoopDatabase(this.directory)
    try {
      const races = new LoopRaceStore(database, () => 1000)
      return act({
        loops: new LoopStore(database, () => 1000),
        races,
        ledger: new LoopBudgetLedger(database, new LoopBudgetStore(database), () => 1000),
        worker: (attempt) => races.worker(RACE, this.lanes.indexOf(attempt) + 1)
      })
    } finally {
      database.close()
    }
  }

  play(event: ParallelAttemptEvent): void {
    this.asHost(({ races, ledger, worker }) => {
      const race = races.require(RACE)
      switch (event.type) {
        case 'reserved':
          return
        case 'sent': {
          const { opId } = races.moveWorker(worker(event.attempt), 'sent')
          expect(ledger.dispatch(LOOP, opId)).toBeNull()
          ledger.bindSession(LOOP, opId, {
            sourceKey: `codex:${event.attempt}`,
            baseline: { costUsd: 0, isPartial: false }
          })
          return
        }
        case 'ended': {
          const isFinal = event.proof === 'exited'
          const { opId } = races.moveWorker(
            worker(event.attempt),
            isFinal ? 'stopped' : 'unknown-end'
          )
          const costUsd = event.costMicros === null ? null : event.costMicros / 1e6
          ledger.settleWorker(LOOP, opId, {
            total:
              costUsd === null
                ? null
                : { sourceKey: `codex:${event.attempt}`, costUsd, isPartial: false },
            isFinal,
            activeMs: isFinal ? 1 : null
          })
          return
        }
        case 'submitted': {
          const from = worker(event.attempt)
          const outcome = submissionOf(race, from)
          if (outcome === 'accepted') {
            races.moveWorker(from, 'submitted', {
              candidateSeq: from.lane,
              contents: filesOf(event.content)
            })
          } else if (outcome === 'late' && from.state === 'stopped') {
            races.moveWorker(from, 'late')
          }
          return
        }
        case 'closed':
          this.tellApart(races)
          races.move(race, 'checking')
          return
        case 'checked': {
          const from = worker(event.attempt)
          if (countsMeasurement(race, from)) {
            races.moveWorker(from, 'checked', {
              measured: measured(from.contents?.tree ?? '', 90, VERDICTS[event.verdict])
            })
          }
          return
        }
        case 'advanced': {
          const workers = races.workers(RACE)
          const { standings } = this.judge(workers)
          const picked = event.picked === null ? null : worker(event.picked).lane
          const parentSeq = nextWaveParent(
            START_CHECKPOINT,
            picked,
            workers.map(({ lane }) => ({
              candidate: lane,
              selectable: standings[lane]?.selectable ?? false
            }))
          )
          workers
            .filter(({ wave }) => wave === event.wave)
            .forEach((next) => races.moveWorker(next, 'reserved', { parentSeq }))
          races.move(race, 'running', { wave: event.wave })
          return
        }
        case 'froze':
          races.move(race, 'selected', { report: this.judge(races.workers(RACE)) })
      }
    })
  }

  read() {
    return this.asHost(({ loops, races, ledger }) => {
      const loop = loops.getLoop(LOOP)
      const { report, wave } = races.require(RACE)
      if (!loop || !report) {
        throw new Error('the race never compared its results')
      }
      const workers = races.workers(RACE)
      const named = (lane: number): string => this.lanes[lane - 1] ?? 'start'
      const namesIn = (...states: RaceWorkerState[]): string[] =>
        workers.filter(({ state }) => states.includes(state)).map(({ lane }) => named(lane))
      const parent = workers.find((worker) => worker.wave === wave)?.parentSeq ?? START_CHECKPOINT
      return {
        eligible: workers
          .filter(({ lane }) => report.standings[lane]?.selectable)
          .map(({ lane }) => named(lane)),
        unchanged: namesIn('unchanged'),
        duplicates: workers.flatMap(({ lane, duplicateOf }) =>
          duplicateOf === null ? [] : [[named(lane), named(duplicateOf)]]
        ),
        // the files of a worker nobody saw stop are never read at all
        late: namesIn('late', 'unknown-end'),
        parent: named(parent),
        heldMicros: loopBudgetSummary(loop, ledger.read(loop)).costMicros.held
      }
    })
  }

  private judge(workers: readonly StoredRaceWorker[]) {
    const from = measured(this.start.contents.tree, 100, VERDICTS.passed)
    return judgeRace(this.start, from, workers, () => 'kept')
  }

  private tellApart(races: LoopRaceStore): void {
    const workers = races.workers(RACE)
    const kinds = distinctResults(
      contentsKey(this.start.contents),
      workers.flatMap(({ lane, contents }) =>
        contents ? [{ lane, contents: contentsKey(contents) }] : []
      )
    )
    for (const worker of workers.filter(({ state }) => state === 'submitted')) {
      const kind = kinds.get(worker.lane)
      if (kind?.kind === 'duplicate') {
        races.moveWorker(worker, 'duplicate', { duplicateOf: kind.of })
      } else if (kind?.kind === 'unchanged') {
        races.moveWorker(worker, 'unchanged')
      }
    }
  }
}

it.each(PARALLEL_ATTEMPT_FIXTURES)('$name', ({ start, events, expected }) => {
  const replay = new StoredReplay(start, events)
  events.forEach((event) => replay.play(event))
  expect(replay.read()).toEqual(expected)
})

it('reads as child tasks: one writer per workspace, and an unseen worker stays unfinished', () => {
  const replay = new StoredReplay('start', [
    { type: 'reserved', attempt: 'seen', wave: 1, boundMicros: 30 },
    { type: 'reserved', attempt: 'unseen', wave: 1, boundMicros: 30 }
  ])
  replay.play({ type: 'sent', attempt: 'seen' })
  replay.play({ type: 'sent', attempt: 'unseen' })
  replay.play({ type: 'ended', attempt: 'seen', proof: 'exited', costMicros: 10 })
  replay.play({ type: 'ended', attempt: 'unseen', proof: 'unproven', costMicros: null })
  const workers = replay.asHost(({ races }) => races.workers(RACE))

  const events: ChildTaskEvent[] = [
    {
      type: 'open',
      rootId: RACE,
      projectKey: 'project',
      hostId: 'local',
      generation: 1,
      policy: 'all-settled'
    },
    ...workers.flatMap(({ lane, opId, state }): ChildTaskEvent[] => {
      const of = { childId: `w${lane}`, attempt: 1, at: 1000 }
      return [
        {
          type: 'attach',
          generation: 1,
          attempt: 1,
          at: 1000,
          opId,
          child: {
            id: of.childId,
            parentId: RACE,
            projectKey: 'project',
            hostId: 'local',
            workspaceId: `worktree-${lane}`,
            writes: true,
            leaseId: null,
            relation: { blocksCompletion: true, cancelWithParent: true, sharesBudget: false }
          }
        },
        { type: 'dispatch', generation: 1, ...of },
        state === 'unknown-end'
          ? { type: 'observe', state: 'unverifiable', ...of }
          : { type: 'end', outcome: 'succeeded', proof: 'exited', ...of }
      ]
    })
  ]
  const tree = events.reduce<ChildTaskTree | null>((before, event) => {
    const { tree: after, outcome } = foldChildTasks(before, event)
    expect(outcome).toMatchObject({ ok: true })
    return after
  }, null)
  const view = tree && describeChildTasks(tree)
  expect(view?.completion).toMatchObject({
    status: 'waiting',
    blockers: [{ childId: 'w2', reason: 'unverifiable' }]
  })
  expect(view?.heldWorkspaces).toEqual([{ workspaceId: 'worktree-2', childId: 'w2', attempt: 1 }])
})
