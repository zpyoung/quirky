import { describe, expect, it } from 'vitest'
import { refereeSignals } from '../../packages/plugin-sdk/referee'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import {
  loopTrajectoryBinding,
  trajectoryProgressEvents,
  trajectoryProgressFindings
} from './loop-trajectory-progress'

const at = (second: number) =>
  new Date(Date.UTC(2026, 11, 24, 10, 0, 0) + second * 1_000).toISOString()
const SNAPSHOT = { id: 'tree-a', digest: 'a'.repeat(64) }

let sequence = 0

function event(
  id: string,
  body: Record<string, unknown>,
  over: {
    attempt?: string
    objectiveRevision?: string
    snapshot?: TrajectoryEvent['snapshot']
    coverage?: TrajectoryEvent['coverage']
    revision?: number
    sourceId?: string
    epoch?: string
    sequence?: number
    sequenceUnknown?: boolean
  } = {}
): TrajectoryEvent {
  sequence += 1
  return {
    version: 1,
    id,
    revision: over.revision ?? 1,
    source: {
      id: over.sourceId ?? 'journal',
      epoch: over.epoch ?? 'epoch-1',
      sequence: over.sequenceUnknown ? { unknown: 'not_reported' } : (over.sequence ?? sequence)
    },
    observedAt: at(sequence),
    scope: {
      project: 'project-1',
      host: 'local',
      objectiveRevision: over.objectiveRevision ?? 'obj-1',
      session: 'session-1',
      run: 'run-1',
      attempt: over.attempt ?? 'attempt-1',
      branch: null,
      turn: 'turn-1'
    },
    actor: { kind: 'agent', id: 'main' },
    span: `span-${id}`,
    parentSpan: null,
    provenance: { producer: 'test-peer', producerVersion: '1.0.0', basis: 'observed' },
    snapshot: over.snapshot === undefined ? SNAPSHOT : over.snapshot,
    coverage: over.coverage ?? { status: 'complete', missing: [] },
    ...body
    // SAFETY: the builder assembles validator-shaped bodies by type; the bridge re-validates every event.
  } as TrajectoryEvent
}

function failedCheck(id: string, over: Parameters<typeof event>[2] = {}): TrajectoryEvent {
  return event(
    id,
    {
      type: 'check',
      check: 'suite',
      status: 'failed',
      evidence: []
    },
    over
  )
}

function passedCheck(id: string, over: Parameters<typeof event>[2] = {}): TrajectoryEvent {
  return event(
    id,
    {
      type: 'check',
      check: 'suite',
      status: 'passed',
      evidence: []
    },
    over
  )
}

function failedBash(id: string, over = {}): TrajectoryEvent {
  return event(
    id,
    {
      type: 'tool',
      phase: 'ended',
      call: `call-${id}`,
      name: 'Bash',
      outcome: 'failure',
      durationMs: 10
    },
    over
  )
}

function edit(id: string, file: string, over: Parameters<typeof event>[2] = {}): TrajectoryEvent {
  return event(id, { type: 'edit', file, change: 'modified', addedLines: 1, removedLines: 0 }, over)
}

const binding = loopTrajectoryBinding('loop-1', 'obj-1', null)
const patternsOf = (events: readonly TrajectoryEvent[]) =>
  trajectoryProgressFindings(events, binding).findings.map(({ pattern }) => pattern)

describe('trajectory progress bridge', () => {
  it('flags three identical failures on one snapshot, in any delivery order', () => {
    const failures = [failedCheck('f1'), failedCheck('f2'), failedCheck('f3')]
    expect(patternsOf(failures)).toEqual(['identical-failure-retry'])
    const shuffled = [failures[2], failures[0], failures[1], failures[0]]
    const findings = trajectoryProgressFindings(shuffled, binding).findings
    expect(findings.map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
    expect(findings[0].evidence).toEqual(['f1', 'f2', 'f3'])
  })

  it('does not flag the same failures on changed snapshots', () => {
    const other = { id: 'tree-b', digest: 'b'.repeat(64) }
    const failures = [
      failedCheck('f1'),
      failedCheck('f2', { snapshot: other }),
      failedCheck('f3', { snapshot: { id: 'tree-c', digest: 'c'.repeat(64) } })
    ]
    expect(patternsOf(failures)).toEqual([])
  })

  it('never reads an unknown outcome or a missing snapshot as a failure run', () => {
    const unknownTask = (id: string) =>
      event(id, {
        type: 'tool',
        phase: 'ended',
        call: `call-${id}`,
        name: 'Bash',
        outcome: { unknown: 'not_reported' },
        durationMs: { unknown: 'not_reported' }
      })
    expect(patternsOf([unknownTask('u1'), unknownTask('u2'), unknownTask('u3')])).toEqual([])
    const noTree = (id: string) => failedCheck(id, { snapshot: { unknown: 'not_reported' } })
    expect(patternsOf([noTree('n1'), noTree('n2'), noTree('n3')])).toEqual([])
  })

  it('keeps agent-reported checks from proving gain or regression', () => {
    const check = (id: string, status: string) =>
      event(id, { type: 'check', check: 'suite', status, evidence: [] })
    const events = [
      check('c1', 'passed'),
      check('c2', 'failed'),
      check('c3', 'failed'),
      check('c4', 'failed')
    ]
    const derived = trajectoryProgressEvents(events, binding)
    expect(derived.every(({ checkDelta }) => checkDelta === 'unknown')).toBe(true)
    expect(derived.every(({ costUsd }) => costUsd === null)).toBe(true)
    const patterns = patternsOf(events)
    expect(patterns).not.toContain('regression')
    expect(patterns).toContain('identical-failure-retry')
  })

  it('excludes another objective behind a gap and starts a fresh window for a new goal', () => {
    const foreign = [
      failedCheck('x1', { objectiveRevision: 'obj-2' }),
      failedCheck('x2', { objectiveRevision: 'obj-2' }),
      failedCheck('x3', { objectiveRevision: 'obj-2' })
    ]
    expect(patternsOf(foreign)).toEqual([])
    expect(trajectoryProgressEvents(foreign, binding)[0].kind).toBe('gap')
    const nextGoal = loopTrajectoryBinding('loop-1', 'obj-2', null)
    expect(nextGoal.scope).not.toBe(binding.scope)
    expect(
      trajectoryProgressFindings(foreign, nextGoal).findings.map(({ pattern }) => pattern)
    ).toEqual(['identical-failure-retry'])
    const mixed = [...foreign.slice(0, 2), failedCheck('y1')]
    expect(patternsOf(mixed)).toEqual([])
  })

  it('does not span a steer or an incomplete stretch', () => {
    const first = failedCheck('f1')
    const second = failedCheck('f2')
    const steer = event('steer-1', { type: 'intervention', action: 'steer' })
    const third = failedCheck('f3')
    expect(patternsOf([first, second, steer, third])).toEqual([])
    expect(patternsOf([third, steer, first, second])).toEqual([])
    expect(patternsOf([second, third, first, steer])).toEqual([])
    const incomplete = (id: string) =>
      failedCheck(id, { coverage: { status: 'partial', missing: ['tool_result'] } })
    expect(
      patternsOf([failedCheck('f1'), failedCheck('f2'), incomplete('f3'), failedCheck('f4')])
    ).not.toContain('identical-failure-retry')
  })

  it('barriers a malformed middle event instead of joining across it', () => {
    const first = failedCheck('f1')
    const second = failedCheck('f2')
    const malformed = event('bad-1', {
      type: 'tool',
      phase: 'ended',
      call: 'call-bad',
      name: 'Bash',
      outcome: 'bogus',
      durationMs: 1
    })
    const third = failedCheck('f3')
    expect(patternsOf([first, second, malformed, third])).toEqual([])
    expect(patternsOf([third, malformed, second, first])).toEqual([])
  })

  it('fails closed when a rejected middle event has no usable sequence', () => {
    const first = failedCheck('f1')
    const second = failedCheck('f2')
    const unsequenced = event(
      'bad-1',
      {
        type: 'tool',
        phase: 'ended',
        call: 'call-bad',
        name: 'Bash',
        outcome: 'bogus',
        durationMs: 1
      },
      { sequenceUnknown: true }
    )
    const third = failedCheck('f3')
    expect(patternsOf([first, second, unsequenced, third])).toEqual([])
    expect(patternsOf([third, unsequenced, second, first])).toEqual([])
    expect(
      trajectoryProgressEvents([first, second, unsequenced, third], binding).some(
        ({ kind }) => kind === 'check'
      )
    ).toBe(false)
    // Positive control: the same three failures with proved sequences still join.
    expect(patternsOf([first, second, third])).toEqual(['identical-failure-retry'])
  })

  it('recommends nothing when an input cannot be placed anywhere', () => {
    // SAFETY: deliberately unplaceable input; the bridge must refuse to order it.
    const garbage = { id: 'garbage-1' } as unknown as TrajectoryEvent
    const events = [failedCheck('f1'), failedCheck('f2'), garbage, failedCheck('f3')]
    expect(patternsOf(events)).toEqual([])
    expect(trajectoryProgressEvents(events, binding)).toHaveLength(1)
    expect(trajectoryProgressEvents(events, binding)[0].kind).toBe('gap')
  })

  it('never lets incomplete evidence supply a positive run', () => {
    const incomplete = (id: string) =>
      failedCheck(id, { coverage: { status: 'partial', missing: ['tool_result'] } })
    expect(patternsOf([incomplete('p1'), failedCheck('f1'), failedCheck('f2')])).toEqual([])
    expect(
      patternsOf([failedCheck('f1'), incomplete('p1'), failedCheck('f2'), failedCheck('f3')])
    ).toEqual([])
  })

  it('never joins identical failures across source or epoch boundaries', () => {
    const fromA = failedCheck('a1', { sourceId: 'source-a', sequence: 1 })
    const fromA2 = failedCheck('a2', { sourceId: 'source-a', sequence: 2 })
    const fromB = failedCheck('b1', { sourceId: 'source-b', sequence: 1 })
    expect(patternsOf([fromA, fromA2, fromB])).toEqual([])
    const restarted = failedCheck('a3', { sourceId: 'source-a', epoch: 'epoch-2', sequence: 1 })
    expect(patternsOf([fromA, fromA2, restarted])).toEqual([])
    expect(
      patternsOf([fromA, fromA2, failedCheck('a3', { sourceId: 'source-a', sequence: 3 })])
    ).toEqual(['identical-failure-retry'])
  })

  it('flags alternating edits with no proven gain', () => {
    const fileA = 'a'.repeat(64)
    const fileB = 'b'.repeat(64)
    const events = [edit('e1', fileA), edit('e2', fileB), edit('e3', fileA)]
    expect(patternsOf(events)).toEqual(['alternation'])
  })

  it('recovers a success on the same input and stays empty with analytics disabled', () => {
    expect(trajectoryProgressEvents([], binding)).toEqual([])
    expect(trajectoryProgressFindings([], binding).findings).toEqual([])
    const events = [failedCheck('f1'), failedCheck('f2'), failedCheck('f3'), passedCheck('p1')]
    const [finding] = trajectoryProgressFindings(events, binding).findings
    expect(finding.status).toBe('recovered')
    expect(finding.resolution?.kind).toBe('relevant-success')
  })

  it('flags overlapping child starts and clears them on completion', () => {
    const childStarted = (id: string, attempt: string) =>
      event(id, {
        type: 'child',
        phase: 'started',
        child: { host: 'local', session: 'session-1', run: 'run-1', attempt }
      })
    const childEnded = (id: string, attempt: string) =>
      event(id, {
        type: 'child',
        phase: 'ended',
        child: { host: 'local', session: 'session-1', run: 'run-1', attempt },
        outcome: 'success'
      })
    const overlapping = [childStarted('k1', 'child-a'), childStarted('k2', 'child-b')]
    expect(patternsOf(overlapping)).toEqual(['overlapping-delegation'])
    const settled = [...overlapping, childEnded('k3', 'child-a'), childEnded('k4', 'child-b')]
    const [finding] = trajectoryProgressFindings(settled, binding).findings
    expect(finding.pattern).toBe('overlapping-delegation')
    expect(finding.status).toBe('recovered')
  })

  it('feeds referee signals only through the loop own attempt names', () => {
    const named = loopTrajectoryBinding('loop-1', 'obj-1', null, {
      attemptBindingOf: () => ({ name: '2.1', delta: 'unknown', waiting: false })
    })
    const events = [failedCheck('f1'), failedCheck('f2'), failedCheck('f3')]
    const findings = trajectoryProgressFindings(events, named).findings
    expect(findings[0].attempts).toEqual(['2.1'])
    const identity = { subject: 'loop:loop-1', objective: 'objective:obj-1' }
    expect(refereeSignals(findings, ['2.1'], named.scope, identity)).toHaveLength(1)
    const opaque = trajectoryProgressFindings(events, binding).findings
    expect(refereeSignals(opaque, ['2.1'], binding.scope, identity)).toEqual([])
    expect(
      refereeSignals(
        opaque,
        ['2.1'],
        loopTrajectoryBinding('loop-2', 'obj-1', null).scope,
        identity
      )
    ).toEqual([])
  })

  it('never calls same-tool calls identical: the tool name is not a command', () => {
    const failures = [failedBash('b1'), failedBash('b2'), failedBash('b3')]
    expect(patternsOf(failures)).toEqual([])
    const derived = trajectoryProgressEvents(failures, binding)
    expect(derived.every(({ command }) => command === null)).toBe(true)
    expect(derived.every(({ checkDelta }) => checkDelta === 'unknown')).toBe(true)
  })

  it('lets an independently improved check clear a failure run', () => {
    const deltas = { 'att-1': 'unchanged', 'att-2': 'improved', 'att-3': 'improved' } as const
    const joined = loopTrajectoryBinding('loop-1', 'obj-1', null, {
      attemptBindingOf: (parts) => {
        const delta = deltas[parts.attempt as keyof typeof deltas]
        return delta ? { name: null, delta, waiting: false } : null
      }
    })
    const failures = [
      failedCheck('f1', { attempt: 'att-1' }),
      failedCheck('f2', { attempt: 'att-2' }),
      failedCheck('f3', { attempt: 'att-3' })
    ]
    expect(trajectoryProgressFindings(failures, joined).findings).toEqual([])
    const flat = loopTrajectoryBinding('loop-1', 'obj-1', null, {
      attemptBindingOf: () => ({ name: null, delta: 'unchanged', waiting: false })
    })
    expect(
      trajectoryProgressFindings(failures, flat).findings.map(({ pattern }) => pattern)
    ).toEqual(['identical-failure-retry'])
  })

  it('joins a known no-gain outcome to alternation instead of guessing', () => {
    const fileA = 'a'.repeat(64)
    const fileB = 'b'.repeat(64)
    const events = [edit('e1', fileA), edit('e2', fileB), edit('e3', fileA)]
    const [unjoined] = trajectoryProgressFindings(events, binding).findings
    expect(unjoined.pattern).toBe('alternation')
    expect(unjoined.confidence).toBe('low')
    expect(unjoined.missingEvidence).toContain('check-delta')
    const flat = loopTrajectoryBinding('loop-1', 'obj-1', null, {
      attemptBindingOf: () => ({ name: null, delta: 'unchanged', waiting: false })
    })
    const [joined] = trajectoryProgressFindings(events, flat).findings
    expect(joined.pattern).toBe('alternation')
    expect(joined.confidence).toBe('medium')
    expect(joined.missingEvidence).toEqual([])
  })

  it('reads events of a waiting attempt as waits, never as retries', () => {
    const waiting = loopTrajectoryBinding('loop-1', 'obj-1', null, {
      attemptBindingOf: (parts) =>
        parts.attempt === 'att-wait' ? { name: null, delta: 'unknown', waiting: true } : null
    })
    const events = [
      failedCheck('f1'),
      failedCheck('f2'),
      failedCheck('w1', { attempt: 'att-wait' }),
      failedCheck('f3')
    ]
    expect(trajectoryProgressFindings(events, waiting).findings).toEqual([])
    expect(trajectoryProgressEvents(events, waiting).some(({ kind }) => kind === 'wait')).toBe(true)
  })
})
