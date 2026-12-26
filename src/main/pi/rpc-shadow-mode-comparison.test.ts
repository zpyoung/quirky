import { describe, expect, it, vi } from 'vitest'
import type {
  Known,
  TrajectoryBody,
  TrajectoryContext,
  TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { proposeShadowAction, type ShadowResult } from '../../shared/adaptive-shadow/shadow-ranking'
import {
  recommendRetention,
  retentionShadowValue
} from '../../shared/adaptive-shadow/shadow-retention'
import {
  ALTERNATION,
  check,
  freezeAt,
  recordingOf,
  timeOf,
  turnEnd,
  usage
} from '../../shared/adaptive-shadow/shadow-recording.test-fixture'
import { PiRpcProgressObserver } from './rpc-progress-observer'
import { requestContext } from '../trace-observation/trace-cost-test-fixture'
import {
  PiRpcProgressRecovery,
  type PiProgressDecision,
  type PiProgressMode
} from './rpc-progress-recovery'
import { compareShadowWithGuidanceModes, type GuidanceBoundary } from './rpc-shadow-mode-comparison'

const idle = { working: false, stopped: false, ended: false, compacting: false }

function frame(partial: Record<string, unknown>): JsonlRpcRecord {
  // SAFETY: the recovery tests feed partial frames through the real observer parser.
  return partial as JsonlRpcRecord
}

function failBash(observer: PiRpcProgressObserver, id: string, at: number): void {
  observer.tool(
    frame({
      type: 'tool_execution_start',
      toolCallId: id,
      toolName: 'bash',
      args: { command: 'pnpm test' }
    }),
    at
  )
  observer.tool(
    frame({
      type: 'tool_execution_end',
      toolCallId: id,
      toolName: 'bash',
      isError: true,
      result: { content: [{ type: 'text', text: '2 failing tests' }] }
    }),
    at + 1
  )
}

function setup(observer: PiRpcProgressObserver, mode: PiProgressMode) {
  const said: string[] = []
  const recovery = new PiRpcProgressRecovery({
    observer,
    mode,
    announce: (text) => said.push(text),
    guard: async () => ({
      stopped: false,
      mode,
      scope: observer.objectiveScope(),
      verificationPending: false
    }),
    now: () => 1000,
    cooldownMs: 0
  })
  return { recovery, said }
}

const boundaryOf = (
  id: string,
  mode: PiProgressMode,
  decision: PiProgressDecision,
  run = 'run-1'
): GuidanceBoundary => ({
  id,
  session: 'session-1',
  run,
  attempt: 'attempt-1',
  mode,
  decision
})

describe('shadow against Observe and Advise on the same run', () => {
  it('joins by run, disagrees honestly, and adds no calls, writes or spend', async () => {
    const observer = new PiRpcProgressObserver('session-1', {
      workspacePath: '/host/folder',
      announce: () => undefined
    })
    failBash(observer, 'c1', 10)
    failBash(observer, 'c2', 20)
    failBash(observer, 'c3', 30)
    const observe = setup(observer, 'observe')
    const advise = setup(observer, 'advise')
    const observeDecision = await observe.recovery.atBoundary(idle)
    const adviseDecision = await advise.recovery.atBoundary(idle)
    expect(observeDecision.kind).toBe('suppressed')
    expect(adviseDecision.kind).toBe('displayed')
    expect(observe.said).toEqual([])
    expect(advise.said).toHaveLength(1)

    const recording = recordingOf(
      [
        usage('request-1', 1, { micros: '4000' }),
        check('unit-1', 2, 'failed'),
        turnEnd('turn-end', 3)
      ],
      { findings: [{ finding: ALTERNATION, events: ['unit-1'] }] }
    )
    const frozen = freezeAt(recording)
    const frozenBefore = JSON.stringify(frozen)
    const toolSpy = vi.spyOn(observer, 'tool')
    const shadow: ShadowResult = proposeShadowAction(frozen, { withheld: new Set() })
    expect(shadow.status).toBe('proposed')
    if (shadow.status !== 'proposed') {
      throw new Error('shadow_refused')
    }
    expect(shadow.proposal).toMatchObject({ proposed: 'independent_review', reason: 'alternation' })
    expect(toolSpy).not.toHaveBeenCalled()
    expect(observe.said).toEqual([])
    expect(advise.said).toHaveLength(1)
    expect(JSON.stringify(frozen)).toBe(frozenBefore)
    expect(proposeShadowAction(freezeAt(recording), { withheld: new Set() })).toEqual(shadow)

    const refused: ShadowResult = { status: 'refused', reason: 'malformed_input', path: 'version' }
    const comparison = compareShadowWithGuidanceModes(
      [shadow, shadow, refused],
      [
        boundaryOf('b-observe', 'observe', observeDecision),
        boundaryOf('b-advise', 'advise', adviseDecision),
        boundaryOf('b-other', 'observe', observeDecision, 'run-9')
      ]
    )
    expect(comparison).toMatchObject({
      proposals: 1,
      refused: { malformed_input: 1 },
      matched: 2,
      unmatchedGuidance: ['b-other'],
      agreed: 0,
      disagreed: 2,
      resetsProposedOnly: [],
      resetsGuidanceOnly: []
    })
    expect(comparison.boundaries.observe).toEqual({ count: 2, announced: 0, suppressed: 2 })
    expect(comparison.boundaries.advise).toEqual({ count: 1, announced: 1, suppressed: 0 })
    expect(comparison.pairs).toContainEqual({
      shadow: 'independent_review',
      mode: 'advise',
      step: 'advice',
      count: 1,
      boundaryIds: ['b-advise']
    })
    expect(comparison.pairs).toContainEqual({
      shadow: 'independent_review',
      mode: 'observe',
      step: 'none',
      count: 1,
      boundaryIds: ['b-observe']
    })
    expect(toolSpy).not.toHaveBeenCalled()
  })
})

function retentionEvent(
  id: string,
  position: number,
  body: TrajectoryBody,
  patch: { branch?: string; context?: Known<TrajectoryContext> } = {}
): TrajectoryEvent {
  return {
    version: 1,
    id,
    revision: 1,
    source: { id: 'log-1', epoch: 'epoch-1', sequence: position },
    observedAt: timeOf(position),
    scope: {
      project: 'project-1',
      host: 'local',
      objectiveRevision: null,
      session: 'session-1',
      run: 'run-1',
      attempt: 'attempt-1',
      branch: patch.branch ?? 'main',
      turn: null
    },
    actor: { kind: 'agent', id: null },
    span: `span:${id}`,
    parentSpan: null,
    provenance: { producer: 'test', producerVersion: '1', basis: 'observed' },
    snapshot: null,
    coverage: { status: 'complete', missing: [] },
    ...(patch.context ? { context: patch.context } : {}),
    ...body
  }
}

function resultEvent(
  id: string,
  position: number,
  output: string,
  patch: { kind?: 'read' | 'recall'; branch?: string } = {}
): TrajectoryEvent {
  return retentionEvent(
    id,
    position,
    {
      type: 'tool',
      call: `call:${id}`,
      name: 'bash',
      phase: 'ended',
      outcome: 'success',
      durationMs: 1
    },
    {
      branch: patch.branch ?? 'main',
      context: {
        version: 1,
        result: {
          kind: patch.kind ?? 'read',
          output,
          source: 'diag-1',
          revision: 'rev-1',
          characters: 8000
        }
      }
    }
  )
}

function requestEvent(
  id: string,
  position: number,
  evicted: string[],
  branch = 'main'
): TrajectoryEvent {
  return retentionEvent(
    id,
    position,
    {
      type: 'usage',
      inference: 'inf-1',
      model: { provider: 'anthropic', id: 'model-1' },
      retryOf: null,
      charge: 'new',
      tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
      cost: { currency: 'USD', micros: '100', quality: 'estimated' }
    },
    {
      branch,
      context: requestContext({ said: ['hello'] }, undefined, evicted).context
    }
  )
}

describe('frozen compaction fixtures', () => {
  const deliveries = [
    usage('request-1', 1, { micros: '4000' }),
    check('unit-1', 2, 'failed'),
    turnEnd('turn-end', 3)
  ]
  const cooldowns = [
    { action: 'independent_review', until: timeOf(30) },
    { action: 'change_approach', until: timeOf(30) }
  ]
  const proposeWith = (retentionEvents: TrajectoryEvent[], retention: unknown) =>
    proposeShadowAction(
      freezeAt(
        recordingOf(
          [
            ...deliveries,
            ...retentionEvents.map((event, index) => ({ position: 4 + index, event }))
          ],
          {
            findings: [{ finding: ALTERNATION, events: ['unit-1'] }],
            cooldowns,
            retention
          }
        )
      ),
      { withheld: new Set() }
    )

  it('cites a fresh-handoff retention recommendation when shadow would reset', () => {
    const retentionEvents = [
      resultEvent('e1', 4, 'diag-out'),
      requestEvent('e2', 5, ['diag-out'], 'feature-a'),
      resultEvent('e3', 6, 'diag-out', { kind: 'recall', branch: 'feature-b' })
    ]
    const recommendation = recommendRetention(retentionEvents)
    expect(recommendation.suggestion).toBe('fresh_handoff')
    const value = retentionShadowValue(recommendation)
    const shadow = proposeWith(retentionEvents, value)
    expect(shadow.status).toBe('proposed')
    if (shadow.status !== 'proposed') {
      throw new Error('shadow_refused')
    }
    expect(shadow.proposal.proposed).toBe('fresh_context')
    expect(shadow.proposal.evidence).toContainEqual({ kind: 'retention', id: value.id })
  })

  it('does not cite retention shadow advice for keep-in-place suggestions', () => {
    const retentionEvents = [
      resultEvent('p1', 4, 'pinned-out'),
      requestEvent('p2', 5, ['pinned-out'])
    ]
    const recommendation = recommendRetention(retentionEvents, {
      pinnedOutputs: new Set(['pinned-out'])
    })
    expect(recommendation.suggestion).toBe('defer_eviction')
    const shadow = proposeWith(retentionEvents, retentionShadowValue(recommendation))
    expect(shadow.status).toBe('proposed')
    if (shadow.status !== 'proposed') {
      throw new Error('shadow_refused')
    }
    expect(shadow.proposal.proposed).toBe('fresh_context')
    expect(shadow.proposal.evidence.some(({ kind }) => kind === 'retention')).toBe(false)
  })
})
