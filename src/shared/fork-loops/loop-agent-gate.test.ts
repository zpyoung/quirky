import { describe, expect, it } from 'vitest'
import { decideAdaptive } from './adaptive-decision'
import {
  decisionBasis,
  decisionInputFromBasis,
  LoopDecisionBasisSchema
} from './adaptive-decision-record'
import { completeObjective, makeAdaptiveLoop } from './adaptive-loop.test-fixture'
import { reviseObjective, type AdaptiveLoopConfig } from './adaptive-objective'
import type { LoopObservation } from './adaptive-observation'
import type { LoopAgentGate, LoopCriticVerdict } from './loop-agent-gate'
import type { DecideNextInput } from './loop-decision-rules'
import type { IterationRecord } from './loop-types'

const adaptive: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: completeObjective
}

function settled(n: number, hits: string[]): IterationRecord {
  return {
    n,
    attempt: 0,
    startedAt: n * 1000,
    endedAt: n * 1000 + 500,
    endReason: 'settled',
    check: null,
    evaluator: null,
    diff: null,
    treeBefore: null,
    treeAfter: null,
    costUsd: null,
    markers: [],
    protectedPathHits: hits,
    checkpointCommit: null
  }
}

function observed(n: number, passes: boolean): LoopObservation {
  return {
    seq: n,
    round: n,
    at: n * 1000 + 600,
    iteration: { n, attempt: 0 },
    scope: 'loop',
    objectiveRevision: 1,
    signalId: 'check-1',
    source: { kind: 'command', subject: 'check-1' },
    input: `tree:${n}`,
    value: passes ? { kind: 'pass' } : { kind: 'fail', detail: 'exit code 1' },
    reliability: 'deterministic',
    evidence: [],
    outputTail: null
  }
}

/** A loop after `iterations` turns whose check has always failed, or passes since the last one. */
function input(
  agents: LoopAgentGate | undefined,
  { iterations, passes, hits = [] }: { iterations: number; passes: boolean; hits?: string[] }
) {
  const numbers = Array.from({ length: iterations }, (_, index) => index + 1)
  const history = numbers.map((n) => settled(n, n === iterations ? hits : []))
  const last = history.at(-1)
  const { config } = makeAdaptiveLoop(completeObjective, null)
  return {
    loop: { ...config, caps: {}, adaptive },
    state: {
      state: 'running',
      iterationsCompleted: iterations,
      activeMs: 0,
      costUsd: null,
      consecutiveCrashesThisIteration: 0,
      maxIterationsGranted: null,
      lastIterationEndedAt: last?.endedAt ?? null,
      nextWallClockTickAt: null
    },
    history,
    latest: last ? { ...last, settlement: 'settled', usageLimit: null } : null,
    now: iterations * 1000 + 700,
    hold: {
      userPaused: false,
      stopRequested: null,
      awaitingApproval: false,
      connection: 'live',
      userTyping: false
    },
    adaptive: {
      objective: reviseObjective(null, adaptive, 0),
      observations: numbers.map((n) => observed(n, passes && n === iterations)),
      currentInput: `tree:${iterations}`,
      attemptsSince: 0,
      reviewedHitsThrough: 0,
      ...(agents ? { agents } : {})
    }
  } satisfies DecideNextInput
}

const gate = (critic: LoopCriticVerdict | null, settledInWindow: number | null = null) => ({
  settledInWindow,
  critic
})

describe('a critic in a decision', () => {
  const decide = (
    critic: LoopCriticVerdict | null,
    options: { passes?: boolean; hits?: string[] } = {}
  ) => decideAdaptive(input(gate(critic), { iterations: 1, passes: true, ...options }), adaptive)

  it('decides nothing without a critic, and accepts after a clear review', () => {
    expect(decide(null).action.kind).toBe('complete')
    expect(decide({ kind: 'clear' })).toEqual(decide(null))
  })

  it('asks for a review before it accepts work that passes every check', () => {
    expect(decide({ kind: 'review' })).toMatchObject({
      action: { kind: 'observe', signals: ['#critic'] },
      explanation: { unmet: [{ id: '#critic', status: 'unobserved' }] }
    })
  })

  it('sends the work back while a finding is open, and shows it as unmet', () => {
    expect(decide({ kind: 'objected', open: 2 })).toMatchObject({
      action: { kind: 'start-iteration' },
      explanation: {
        unmet: [{ id: '#critic', status: 'failed', detail: 'the critic has 2 open findings' }]
      }
    })
  })

  it('stops for a person instead of accepting when reviews lead nowhere', () => {
    expect(decide({ kind: 'rounds-used', open: 1 }).action).toMatchObject({
      kind: 'pause',
      reason: 'no-progress',
      detail: 'critic-rounds-used'
    })
    expect(decide({ kind: 'unavailable', reason: 'timed out' }).action).toMatchObject({
      kind: 'pause',
      reason: 'measurement-unavailable',
      detail: 'critic-unavailable'
    })
  })

  it('has no say while a check fails, whatever it said about the work', () => {
    const without = decide(null, { passes: false })
    expect(without.action.kind).toBe('start-iteration')
    for (const verdict of [
      { kind: 'clear' },
      { kind: 'review' },
      { kind: 'rounds-used', open: 1 }
    ] as const) {
      expect(decide(verdict, { passes: false })).toEqual(without)
    }
  })

  it('cannot clear a change to a protected path', () => {
    const without = decide(null, { hits: ['.env'] })
    expect(without.action.kind).toBe('pause')
    expect(decide({ kind: 'clear' }, { hits: ['.env'] })).toEqual(without)
  })
})

describe('the stall window in a decision', () => {
  const decide = (settledInWindow?: number | null) =>
    decideAdaptive(
      input(settledInWindow === undefined ? undefined : gate(null, settledInWindow), {
        iterations: 5,
        passes: false
      }),
      adaptive
    ).action

  it('gives a step three iterations to help before the loop pauses', () => {
    const stalled = { kind: 'pause', reason: 'no-progress' }
    expect(decide()).toMatchObject(stalled)
    expect(decide(null)).toMatchObject(stalled)
    expect(decide(2).kind).toBe('start-iteration')
    expect(decide(3)).toMatchObject(stalled)
  })
})

describe('a recorded decision', () => {
  it('replays with the same review and window', () => {
    const agents = gate({ kind: 'objected', open: 1 }, 2)
    const original = input(agents, { iterations: 1, passes: true })
    const stored = LoopDecisionBasisSchema.parse(
      JSON.parse(JSON.stringify(decisionBasis(original)))
    )
    const replayed = decisionInputFromBasis(
      stored,
      original.history,
      original.adaptive.observations
    )
    expect(decideAdaptive(replayed, adaptive)).toEqual(decideAdaptive(original, adaptive))
  })

  it('keeps the plan out of the settings an older build reads strictly', () => {
    const original = input(undefined, { iterations: 1, passes: true })
    const basis = decisionBasis({
      ...original,
      loop: {
        ...original.loop,
        agents: { version: 1, exploration: 'new-approach', pool: [], maxChanges: 4 }
      }
    })
    expect(basis.loop).not.toHaveProperty('agents')
  })
})
