import type { LoopHistoryPort } from './loop-sync'
import { loopRecordSchema, type LoopSummary } from './loop-record'
import type { JudgedLoop } from './loop-outcomes'

const HOUR = 3_600_000
export const LOOP_START = Date.parse('2026-08-01T10:00:00.000Z')

export const REVISION = '1'.repeat(64)

const attempt = (disposition: string, index: number) => ({
  n: index + 1,
  attempt: 1,
  objectiveRevision: 1,
  sessionPolicy: 'fresh',
  restored: false,
  steered: false,
  disposition,
  startedAt: LOOP_START,
  endedAt: LOOP_START + HOUR,
  activeMs: null,
  waitingMs: null,
  cost: { micros: null, quality: 'unavailable' },
  changedPaths: null,
  checks: { passed: 1, failed: 0, unknown: 0, dropped: 0 }
})

/** What the host answers for a loop that ended and says it is verified. */
export function hostLoop(id: string, changes: Record<string, unknown> = {}) {
  return {
    version: 1,
    id,
    revision: REVISION,
    purpose: 'live',
    workspace: 'git',
    state: 'ended',
    pauseReason: null,
    outcome: 'verified',
    startedAt: LOOP_START,
    endedAt: LOOP_START + HOUR,
    iterations: 3,
    objective: {
      class: 'complete',
      revision: 1,
      signals: { command: 1, evaluator: 0, rubric: 0 }
    },
    policy: {
      preset: 'until-done',
      sessionPolicy: 'fresh',
      handoff: null,
      advice: null,
      pacing: 'on-idle',
      asksBeforeNext: false,
      checkpointRecovery: null,
      limits: ['iterations'],
      agents: null,
      race: null,
      asksBeforeReset: false,
      edited: false
    },
    roles: { worker: { agent: 'claude', model: 'model-a' }, otherWorkers: false, judge: null },
    total: {
      cost: { micros: 2_000_000, quality: 'reported' },
      assumedMicros: 0,
      activeMs: HOUR,
      waitingMs: null
    },
    interventions: { steerNotes: 0, limitsLoosened: null, resultChosen: null },
    attempts: ['advanced', 'advanced', 'crashed'].map(attempt),
    decisions: [],
    checkpoints: [],
    restores: [],
    ownerDecisions: [60_000, null].map((waitedMs, index) => ({
      id: String(index).repeat(64),
      kind: 'restore',
      state: waitedMs === null ? 'pending' : 'approved',
      askedAt: LOOP_START,
      waitedMs
    })),
    races: [],
    omitted: {
      attempts: 0,
      decisions: 0,
      checkpoints: 0,
      restores: 0,
      ownerDecisions: 0,
      races: 0,
      iterations: 0
    },
    ...changes
  }
}

/** A host whose list and records a test sets. */
export class FixtureLoopHistory implements LoopHistoryPort {
  readonly records = new Map<string, ReturnType<typeof hostLoop>>()
  readonly unreadable = new Set<string>()
  readonly reads: string[] = []
  pageSize = 50
  failure: string | null = null
  /** Cursors that no longer work, once each. */
  readonly expired = new Set<string>()
  onPage: () => void = () => {}
  onRead: () => void = () => {}

  add(id: string, changes: Record<string, unknown> = {}): void {
    this.records.set(id, hostLoop(id, changes))
  }

  readonly list: LoopHistoryPort['list'] = async ({ cursor = '0' }) => {
    if (this.failure) {
      throw new Error(this.failure)
    }
    if (this.expired.delete(cursor)) {
      throw new Error('cursor_expired')
    }
    this.onPage()
    const start = Number(cursor)
    const end = start + this.pageSize
    const items = [...this.records.values()].slice(start, end)
    return {
      items: items.map(({ id, revision }) => ({ id, revision })),
      cursor: end < this.records.size ? String(end) : null
    }
  }

  readonly read: LoopHistoryPort['read'] = async ({ id }) => {
    this.reads.push(id)
    this.onRead()
    if (this.unreadable.has(id)) {
      throw new Error('loop_unreadable')
    }
    const record = this.records.get(id)
    if (!record) {
      throw new Error('loop_not_found')
    }
    return record
  }
}

/** One loop as the comparison sees it. */
export function judgedLoop(
  loopId: string,
  changes: Partial<Omit<JudgedLoop, 'summary'>> = {},
  summary: (before: LoopSummary) => LoopSummary = (before) => before
): JudgedLoop {
  return {
    loopId,
    summary: summary(loopRecordSchema.parse(hostLoop(loopId))),
    revision: REVISION,
    readAt: LOOP_START + HOUR,
    isUnreadable: false,
    isGone: false,
    links: [],
    link: null,
    issueId: 'SHOP-1',
    laterProblem: false,
    taskClass: 'bug-fix',
    risk: 'low',
    outcome: { state: 'confirmed', from: 'issue', reason: 'stayed-fixed' },
    ...changes
  }
}
