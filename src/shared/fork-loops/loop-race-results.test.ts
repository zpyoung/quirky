import { expect, it } from 'vitest'
import {
  emptyBudget,
  foldBudget,
  summarizeBudget,
  type BudgetEvent,
  type BudgetState
} from '../../packages/plugin-sdk/budget-reservations'
import {
  compareCandidates,
  type ObjectiveComparison
} from '../../packages/plugin-sdk/objective-comparison'
import {
  PARALLEL_ATTEMPT_FIXTURES,
  type ParallelAttemptEvent
} from '../../packages/plugin-sdk/parallel-attempt-fixtures'
import type { RaceState, RaceWorkerState } from './loop-race'
import {
  countsMeasurement,
  distinctResults,
  nextWaveParent,
  submissionOf,
  type RaceSubmission
} from './loop-race-results'

const START_CHECKPOINT = 0
const RULES: ObjectiveComparison = {
  version: 1,
  id: 'race',
  revision: 'r1',
  basis: {},
  constraints: ['checks'],
  metrics: [{ id: 'size', unit: 'KB', direction: 'minimize', tolerance: 0, limit: null }],
  uncertainty: 'supported-only'
}
const STATUS = { passed: 'passed', failed: 'failed', unknown: 'unknown' } as const

type Worker = {
  attempt: string
  lane: number
  wave: number
  state: RaceWorkerState
  verdict: keyof typeof STATUS
  duplicateOf: number | null
}

function isSelectable({ attempt, verdict }: Worker): boolean {
  const report = compareCandidates(RULES, [
    {
      version: 1,
      id: attempt,
      parentId: null,
      withdrawn: null,
      basis: {},
      constraints: [{ id: 'checks', status: STATUS[verdict], reason: null }],
      metrics: {
        size: { value: 1, unit: 'KB', uncertainty: null, samples: 1, reason: null, evidence: [] }
      }
    }
  ])
  return report.rows[0]?.selectable === true
}

/** Drives the race rules the way a runner does, with a worker's lane as its checkpoint. */
class Replay {
  readonly workers: Worker[] = []
  readonly late: string[] = []
  /** In the order they arrived. */
  private readonly handedIn: RaceSubmission[] = []
  readonly race: { state: RaceState; wave: number } = { state: 'running', wave: 1 }
  parent = START_CHECKPOINT
  budget: BudgetState = foldBudget(emptyBudget(), {
    type: 'open',
    allowance: { id: 'loop', parentId: null, state: 'open', limits: { costMicros: 1000 } }
  }).state

  constructor(private readonly start: string) {}

  play(event: ParallelAttemptEvent): void {
    switch (event.type) {
      case 'reserved':
        this.reserve(event)
        return
      case 'sent':
        this.of(event.attempt).state = 'sent'
        this.fold({ type: 'dispatch', opId: event.attempt, now: 0 })
        return
      case 'ended':
        this.end(event)
        return
      case 'submitted':
        this.submit(event)
        return
      case 'closed':
        this.close()
        return
      case 'checked': {
        const worker = this.of(event.attempt)
        if (countsMeasurement(this.race, worker)) {
          worker.state = 'checked'
          worker.verdict = event.verdict
        }
        return
      }
      case 'advanced':
        this.advance(event)
        return
      case 'froze':
        this.race.state = 'selected'
    }
  }

  named(lane: number): string {
    return this.workers.find((worker) => worker.lane === lane)?.attempt ?? 'start'
  }

  private of(attempt: string): Worker {
    const worker = this.workers.find((entry) => entry.attempt === attempt)
    if (!worker) {
      throw new Error(`Attempt ${attempt} was never reserved`)
    }
    return worker
  }

  private fold(event: BudgetEvent): void {
    const { state, outcome } = foldBudget(this.budget, event)
    expect(outcome.ok).toBe(true)
    this.budget = state
  }

  private reserve(event: Extract<ParallelAttemptEvent, { type: 'reserved' }>): void {
    const { attempt, wave, boundMicros } = event
    this.workers.push({
      attempt,
      lane: this.workers.length + 1,
      wave,
      state: 'reserved',
      verdict: 'unknown',
      duplicateOf: null
    })
    this.fold({
      type: 'reserve',
      operation: {
        opId: attempt,
        digest: attempt,
        allowanceId: 'loop',
        kind: 'worker',
        pool: 'work',
        round: null,
        slots: 1,
        uses: {},
        metered: true,
        bound: { costMicros: boundMicros, activeMs: null },
        boundKind: { costMicros: 'estimate', activeMs: 'none' }
      },
      now: 0
    })
  }

  private end(event: Extract<ParallelAttemptEvent, { type: 'ended' }>): void {
    const { attempt, proof, costMicros } = event
    this.of(attempt).state = proof === 'exited' ? 'stopped' : 'unknown-end'
    if (costMicros !== null) {
      const sourceKey = `session:${attempt}`
      this.fold({ type: 'bind', opId: attempt, sourceKey, baselineMicros: 0 })
      this.fold({
        type: 'observe',
        sourceKey,
        cumulativeMicros: costMicros,
        quality: 'estimated',
        final: true
      })
    }
    const quality = costMicros === null ? 'unavailable' : 'estimated'
    this.fold({ type: 'finish', opId: attempt, quality, activeMs: 1 })
  }

  private submit({ attempt, content }: { attempt: string; content: string }): void {
    const worker = this.of(attempt)
    const outcome = submissionOf(this.race, worker)
    if (outcome === 'accepted') {
      worker.state = 'submitted'
      this.handedIn.push({ lane: worker.lane, contents: content })
    } else if (outcome === 'late') {
      worker.state = 'late'
      this.late.push(attempt)
    }
  }

  private close(): void {
    const results = distinctResults(this.start, this.handedIn)
    for (const worker of this.workers.filter(({ state }) => state === 'submitted')) {
      const result = results.get(worker.lane)
      if (result?.kind === 'duplicate') {
        worker.state = 'duplicate'
        worker.duplicateOf = result.of
      } else if (result?.kind === 'unchanged') {
        worker.state = 'unchanged'
      }
    }
    this.race.state = 'checking'
  }

  private advance({ wave, picked }: { wave: number; picked: string | null }): void {
    this.parent = nextWaveParent(
      this.parent,
      picked === null ? null : this.of(picked).lane,
      this.workers.map((worker) => ({ candidate: worker.lane, selectable: isSelectable(worker) }))
    )
    this.race.wave = wave
    this.race.state = 'running'
  }
}

it.each(PARALLEL_ATTEMPT_FIXTURES)('$name', ({ start, events, expected }) => {
  const replay = new Replay(start)
  events.forEach((event) => replay.play(event))
  const { workers, late, parent } = replay
  const namesIn = (state: RaceWorkerState) =>
    workers.filter((worker) => worker.state === state).map(({ attempt }) => attempt)
  expect({
    eligible: workers
      .filter((worker) => worker.state === 'checked' && isSelectable(worker))
      .map(({ attempt }) => attempt),
    unchanged: namesIn('unchanged'),
    duplicates: workers.flatMap(({ attempt, duplicateOf }) =>
      duplicateOf === null ? [] : [[attempt, replay.named(duplicateOf)]]
    ),
    late,
    parent: replay.named(parent),
    heldMicros: summarizeBudget(replay.budget, 'loop')?.heldMicros
  }).toEqual(expected)
})
