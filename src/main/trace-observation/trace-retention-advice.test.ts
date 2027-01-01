import { describe, expect, it } from 'vitest'
import type {
  Known,
  TrajectoryBody,
  TrajectoryContext,
  TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import {
  deriveTraceAttemptFacts,
  TRACE_REPEATED_TOOL_FAILURE
} from '../../packages/plugin-sdk/trace-patterns.js'
import { requestContext } from './trace-cost-test-fixture'
import { retentionAdvice } from './trace-retention-advice'

/** Fixture events all stand at this second unless a test moves them. */
const BASE_MS = Date.parse('2026-12-26T00:00:00.000Z')
const PROVENANCE = { pinRevision: 1, pinAsOfMs: BASE_MS, pinBranch: 'main' }

const EMPTY_EVIDENCE = { pinnedOutputs: new Set<string>(), deniedOutputs: new Set<string>() }

function event(
  id: string,
  body: TrajectoryBody,
  patch: {
    branch?: string
    session?: string
    run?: string
    sequence?: number
    atSeconds?: number
    objectiveRevision?: string
    context?: Known<TrajectoryContext>
  } = {}
): TrajectoryEvent {
  return {
    version: 1,
    id,
    revision: 1,
    source: { id: 'log-1', epoch: 'epoch-1', sequence: patch.sequence ?? 1 },
    observedAt: new Date(
      Date.parse('2026-12-26T00:00:00.000Z') + (patch.atSeconds ?? 0) * 1000
    ).toISOString(),
    scope: {
      project: 'project-1',
      host: 'host-1',
      objectiveRevision: patch.objectiveRevision ?? null,
      session: patch.session ?? 'session-1',
      run: patch.run ?? 'run-1',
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
  patch: { kind?: 'read' | 'recall'; branch?: string; session?: string } = {}
): TrajectoryEvent {
  return event(
    id,
    {
      type: 'tool',
      call: `call:${id}`,
      name: 'bash',
      phase: 'ended',
      outcome: 'success',
      durationMs: 1
    },
    {
      branch: patch.branch,
      session: patch.session,
      context: {
        version: 1,
        result: {
          kind: patch.kind ?? 'read',
          output: 'diag-out',
          source: 'diag-1',
          revision: 'rev-1',
          characters: 8_000
        }
      }
    }
  )
}

function requestEvent(id: string, session?: string): TrajectoryEvent {
  return event(id, usageBody(), {
    session,
    context: requestContext({ said: ['hello'] }, undefined, ['diag-out']).context
  })
}

function usageBody() {
  return {
    type: 'usage' as const,
    inference: 'inf-1',
    model: { provider: 'anthropic', id: 'model-1' },
    retryOf: null,
    charge: 'new' as const,
    tokens: { input: 10_000, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    cost: { currency: 'USD', micros: '20000', quality: 'estimated' as const }
  }
}

function compactionEvent(id: string, branch?: string): TrajectoryEvent {
  return event(
    id,
    {
      type: 'compaction',
      trigger: 'automatic',
      tokensBefore: 50_000,
      tokensAfter: 10_000,
      outcome: 'success'
    },
    { branch }
  )
}

function settlementEvent(id: string): TrajectoryEvent {
  return event(id, {
    type: 'settlement',
    target: 'turn',
    outcome: 'success'
  })
}

/** A diagnostic evicted and recalled twice before compaction, then re-fetched after it. */
function history(): TrajectoryEvent[] {
  return [
    resultEvent('e1'),
    requestEvent('e2'),
    resultEvent('e3', { kind: 'recall' }),
    requestEvent('e4'),
    resultEvent('e5', { kind: 'recall' }),
    event('e6', usageBody()),
    compactionEvent('e7'),
    resultEvent('e8', { kind: 'recall' }),
    settlementEvent('e9')
  ]
}

describe('retentionAdvice', async () => {
  it('recommends from pre-compaction evidence and confirms it against post-compaction re-fetches', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('defer_eviction')
    expect(advice.compactions).toBe(1)
    expect(advice.comparison?.verdict).toBe('supported')
    // 8,000 characters is 2,000 tokens; the window's own usage prices them at $0.004.
    expect(advice.projectedTokens).toBe(2_000)
    expect(advice.projectedMicros).toBe(4_000)
    expect(advice.evidenceIds).toContain('e2')
  })

  it('answers none with no_compaction when the history never compacted', async () => {
    const advice = await retentionAdvice({
      events: [resultEvent('e1'), requestEvent('e2')],
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice).toMatchObject({
      suggestion: 'none',
      reasons: ['no_compaction'],
      comparison: null,
      compactions: 0
    })
  })

  it('excludes foreign-scope events from the evidence', async () => {
    const events = [
      resultEvent('f1', { session: 'session-2' }),
      requestEvent('f2', 'session-2'),
      resultEvent('f3', { kind: 'recall', session: 'session-2' }),
      resultEvent('e1'),
      requestEvent('e2'),
      resultEvent('e3', { kind: 'recall' }),
      compactionEvent('e4')
    ]
    const advice = await retentionAdvice({
      events,
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    // Scoped history recovered only once, below the retention threshold.
    expect(advice.suggestion).toBe('none')
    expect(advice.missing).toContain('foreign_scope_excluded')
    expect(advice.evidenceIds).not.toContain('f2')
  })

  it('marks the comparison unknown when the branch changed since compaction', async () => {
    const events = [
      ...history().slice(0, 7),
      resultEvent('e8', { kind: 'recall', branch: 'feature' })
    ]
    const advice = await retentionAdvice({
      events,
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.comparison?.verdict).toBe('unknown')
    expect(advice.comparison?.notes).toContain('branch_changed_since_compaction')
  })

  it('reports incomplete coverage instead of hiding it', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 3
    })
    expect(advice.missing).toContain('collection_incomplete')
  })

  it('replays shadow at the compaction cut against Observe and Advise, without acting', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.shadowReplay).toMatchObject({
      proposed: 'abstain',
      reason: 'inadequate_evidence',
      takenAction: null,
      nextStatus: null,
      guidance: { matched: 2, agreed: 2, disagreed: 0 }
    })
  })

  it('makes no retention recommendation without pin or denial evidence', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: null,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('none')
    expect(advice.reasons).toContain('pin_or_denial_evidence_unavailable')
    expect(advice.missing).toContain('pin_evidence_unavailable')
    expect(advice.missing).toContain('denial_evidence_unavailable')
    expect(advice.missing).toContain('pin_denial_owner_evidence_unavailable')
    expect(advice.evidenceIds).toEqual([])
    expect(advice.projectedTokens).toBe(0)
    expect(advice.shadowReplay).not.toBeNull()
  })

  it('refuses owner evidence attested after the compaction cut', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      pinRevision: 1,
      pinAsOfMs: BASE_MS + 1000,
      pinBranch: 'main',
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('none')
    expect(advice.missing).toContain('pin_denial_future_evidence')
    expect(advice.reasons).toContain('pin_denial_future_evidence')
    expect(advice.shadowReplay?.missing).toContain('denial_evidence_unavailable')
  })

  it('refuses owner evidence attested before the window opened', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      pinRevision: 1,
      pinAsOfMs: BASE_MS - 1000,
      pinBranch: 'main',
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('none')
    expect(advice.missing).toContain('pin_denial_stale_evidence')
  })

  it('refuses owner evidence attested for another branch', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      pinBranch: 'feature',
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('none')
    expect(advice.missing).toContain('pin_denial_branch_mismatch')
  })

  it('refuses owner evidence without a provenanced branch', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      pinRevision: 1,
      pinAsOfMs: BASE_MS,
      pinBranch: null,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('none')
    expect(advice.missing).toContain('pin_denial_branch_unverified')
  })

  it('protects a pinned diagnostic evicted only once', async () => {
    const events = [
      resultEvent('p1'),
      requestEvent('p2'),
      resultEvent('p3', { kind: 'recall' }),
      compactionEvent('p4')
    ]
    const advice = await retentionAdvice({
      events,
      session: 'session-1',
      pinEvidence: { pinnedOutputs: new Set(['diag-out']), deniedOutputs: new Set() },
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('defer_eviction')
    expect(advice.reasons).toContain('pinned_evicted')
  })

  it('does not recommend retention when the source changed before the recall', async () => {
    const events = [
      resultEvent('c1'),
      requestEvent('c2'),
      event('c3', {
        type: 'edit',
        file: 'diag-1',
        change: 'modified',
        addedLines: 1,
        removedLines: 1
      }),
      resultEvent('c4', { kind: 'recall' }),
      compactionEvent('c5')
    ]
    const advice = await retentionAdvice({
      events,
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('none')
    expect(advice.evidenceIds).toEqual([])
  })

  it('refuses attested handles the window never held', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: { pinnedOutputs: new Set(['never-seen']), deniedOutputs: new Set() },
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('none')
    expect(advice.missing).toContain('pin_denial_binding_stale')
    expect(advice.reasons).toContain('pin_denial_binding_stale')
  })

  it('lets denial win over a pin on the same diagnostic', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: { pinnedOutputs: new Set(['diag-out']), deniedOutputs: new Set(['diag-out']) },
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('none')
    expect(advice.reasons).toContain('artifact_denied')
    expect(advice.reasons).not.toContain('pinned_evicted')
    expect(advice.shadowReplay).toMatchObject({ proposed: null, reason: 'withheld_reference' })
  })

  it('refuses the replay when the compaction itself is undated', async () => {
    const events = history().map((entry) =>
      entry.id === 'e7' ? { ...entry, observedAt: { unknown: 'not_reported' } as const } : entry
    )
    const advice = await retentionAdvice({
      events,
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.shadowReplay).toMatchObject({ proposed: null, reason: 'no_dated_compaction' })
  })

  it('reads a whole project when no session is named', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: null,
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('defer_eviction')
  })

  it('refuses the shadow replay instead of feeding it a denied artifact', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: { pinnedOutputs: new Set(), deniedOutputs: new Set(['diag-out']) },
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.suggestion).toBe('none')
    expect(advice.shadowReplay).toMatchObject({
      proposed: null,
      reason: 'withheld_reference',
      retrieval: null
    })
    expect(advice.shadowReplay?.missing).toContain('shadow_refused')
    expect(advice.shadowReplay?.missing).not.toContain('denial_evidence_unavailable')
  })

  it('keeps the proposal identical when only the future after the cut changes', async () => {
    const base = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    const changed = await retentionAdvice({
      events: [
        ...history().slice(0, 8),
        event('x1', { type: 'check', check: 'unit', status: 'failed', evidence: [] }),
        event('x2', { type: 'settlement', target: 'attempt', outcome: 'failure' })
      ],
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(changed.shadowReplay?.proposed).toBe(base.shadowReplay?.proposed)
    expect(changed.shadowReplay?.reason).toBe(base.shadowReplay?.reason)
    expect(changed.shadowReplay?.guidance).toEqual(base.shadowReplay?.guidance)
    expect(changed.shadowReplay?.missing).toContain('waits_evidence_unavailable')
    expect(changed.shadowReplay?.missing).toContain('cooldowns_evidence_unavailable')
    expect(changed.shadowReplay?.missing).toContain('budget_evidence_unavailable')
    expect(changed.shadowReplay?.missing).toContain('retrieval_evidence_unavailable')
    expect(changed.shadowReplay?.missing).toContain('capabilities_evidence_unavailable')
    expect(changed.shadowReplay?.retrieval).toBeNull()
  })

  it('abstains on repeated tool failures while cooldown evidence is unknown', async () => {
    const scoped = { objectiveRevision: 'goal-1' }
    const toolFailure = (id: string, sequence: number, atSeconds: number) =>
      event(
        id,
        {
          type: 'tool',
          call: `call:${id}`,
          name: 'bash',
          phase: 'ended',
          outcome: 'failure',
          durationMs: 1
        },
        { ...scoped, sequence, atSeconds }
      )
    // A proven objective revision and distinct ordered positions make the finding groundable;
    // the failed check makes the attempt readable at all. The repeated tool failure is the
    // recognized finding, and unknown cooldown/capability evidence is what refuses every
    // intervention, leaving abstention as the proposal.
    const before = [
      toolFailure('t1', 1, 0),
      toolFailure('t2', 2, 10),
      event(
        't3',
        { type: 'check', check: 'unit', status: 'failed', evidence: [] },
        { ...scoped, sequence: 3, atSeconds: 20 }
      ),
      event(
        't4',
        {
          type: 'compaction',
          trigger: 'automatic',
          tokensBefore: 50000,
          tokensAfter: 10000,
          outcome: 'success'
        },
        { ...scoped, sequence: 4, atSeconds: 30 }
      )
    ]
    const facts = deriveTraceAttemptFacts(before, 'attempt-1', 'run-1')
    expect(
      facts?.signals.find((signal) => signal.pattern.id === TRACE_REPEATED_TOOL_FAILURE.id)
        ?.presence
    ).toBe('present')
    const once = event('r1', {
      type: 'tool',
      call: 'call:r1',
      name: 'read',
      phase: 'ended',
      outcome: 'failure',
      durationMs: 1
    })
    // One failure that is delivered twice is no repeated failure, so it is no evidence of one.
    expect(
      deriveTraceAttemptFacts([once, once, ...before], 'attempt-1', 'run-1')?.toolFailureIds
    ).toEqual(['t1', 't2'])
    const advice = await retentionAdvice({
      events: before,
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.shadowReplay).toMatchObject({ proposed: 'abstain', reason: 'fixation' })
    expect(advice.shadowReplay?.missing).toContain('cooldowns_evidence_unavailable')
    expect(advice.shadowReplay?.missing).toContain('capabilities_evidence_unavailable')
  })

  it('makes no recommendation when the grant was revoked since collection', async () => {
    const advice = await retentionAdvice({
      events: history(),
      session: 'session-1',
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0,
      revoked: true
    })
    expect(advice.suggestion).toBe('none')
    expect(advice.reasons).toContain('grant_revoked')
    expect(advice.missing).toContain('grant_revoked')
    expect(advice.projectedTokens).toBe(0)
    expect(advice.evidenceIds).toEqual([])
    expect(advice.shadowReplay).toBeNull()
    expect(advice.comparison).toBeNull()
  })

  it('supplies a verified recovery from another session as retrieval evidence', async () => {
    const candidate = [
      event(
        'f1',
        {
          type: 'tool',
          call: 'call:f1',
          name: 'bash',
          phase: 'ended',
          outcome: 'failure',
          durationMs: 1
        },
        { session: 'session-2', run: 'run-2' }
      ),
      event(
        'f2',
        { type: 'edit', file: 'diag-1', change: 'modified', addedLines: 1, removedLines: 1 },
        { session: 'session-2', run: 'run-2' }
      ),
      event(
        'f3',
        {
          type: 'check',
          check: 'unit',
          status: 'passed',
          evidence: [{ id: 'ev-1', digest: null }]
        },
        { session: 'session-2', run: 'run-2' }
      )
    ]
    const subjectFailure = event('e6b', {
      type: 'tool',
      call: 'call:e6b',
      name: 'bash',
      phase: 'ended',
      outcome: 'failure',
      durationMs: 1
    })
    const events = [
      ...candidate,
      ...history().slice(0, 7),
      subjectFailure,
      compactionEvent('e7b'),
      resultEvent('e8')
    ]
    const advice = await retentionAdvice({
      events,
      session: null,
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.shadowReplay?.retrieval).toEqual({ candidates: 1, verified: 1, applicable: 0 })
    expect(advice.shadowReplay?.missing).not.toContain('retrieval_evidence_unavailable')
  })

  it('excludes retrieval candidates from another branch', async () => {
    const candidate = [
      event(
        'g1',
        {
          type: 'tool',
          call: 'call:g1',
          name: 'bash',
          phase: 'ended',
          outcome: 'failure',
          durationMs: 1
        },
        { session: 'session-2', run: 'run-2', branch: 'feature' }
      ),
      event(
        'g2',
        { type: 'edit', file: 'diag-1', change: 'modified', addedLines: 1, removedLines: 1 },
        { session: 'session-2', run: 'run-2', branch: 'feature' }
      ),
      event(
        'g3',
        {
          type: 'check',
          check: 'unit',
          status: 'passed',
          evidence: [{ id: 'ev-1', digest: null }]
        },
        { session: 'session-2', run: 'run-2', branch: 'feature' }
      )
    ]
    const subjectFailure = event('e6b', {
      type: 'tool',
      call: 'call:e6b',
      name: 'bash',
      phase: 'ended',
      outcome: 'failure',
      durationMs: 1
    })
    const events = [
      ...candidate,
      ...history().slice(0, 7),
      subjectFailure,
      compactionEvent('e7b'),
      resultEvent('e8')
    ]
    const advice = await retentionAdvice({
      events,
      session: null,
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.shadowReplay?.retrieval).toBeNull()
    expect(advice.shadowReplay?.missing).toContain('retrieval_evidence_unavailable')
  })

  it('excludes retrieval candidates that cite a denied output', async () => {
    const candidateResult = event(
      'h0',
      {
        type: 'tool',
        call: 'call:h0',
        name: 'read',
        phase: 'ended',
        outcome: 'success',
        durationMs: 1
      },
      {
        session: 'session-2',
        run: 'run-2',
        context: {
          version: 1,
          result: {
            kind: 'read',
            output: 'diag-out',
            source: 'diag-1',
            revision: 'rev-1',
            characters: 8000
          }
        }
      }
    )
    const candidate = [
      candidateResult,
      event(
        'h1',
        {
          type: 'tool',
          call: 'call:h1',
          name: 'bash',
          phase: 'ended',
          outcome: 'failure',
          durationMs: 1
        },
        { session: 'session-2', run: 'run-2' }
      ),
      event(
        'h2',
        { type: 'edit', file: 'diag-1', change: 'modified', addedLines: 1, removedLines: 1 },
        { session: 'session-2', run: 'run-2' }
      ),
      event(
        'h3',
        {
          type: 'check',
          check: 'unit',
          status: 'passed',
          evidence: [{ id: 'ev-1', digest: null }]
        },
        { session: 'session-2', run: 'run-2' }
      )
    ]
    const subjectFailure = event('e6b', {
      type: 'tool',
      call: 'call:e6b',
      name: 'bash',
      phase: 'ended',
      outcome: 'failure',
      durationMs: 1
    })
    const events = [
      ...candidate,
      ...history().slice(0, 7),
      subjectFailure,
      compactionEvent('e7b'),
      resultEvent('e8')
    ]
    const advice = await retentionAdvice({
      events,
      session: null,
      pinEvidence: { pinnedOutputs: new Set(), deniedOutputs: new Set(['diag-out']) },
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.shadowReplay?.retrieval).toBeNull()
  })

  it('marks a shared check failure applicable and a tool name alone only partial', async () => {
    const candidate = [
      event(
        'k1',
        { type: 'check', check: 'unit', status: 'failed', evidence: [] },
        { session: 'session-2', run: 'run-2' }
      ),
      event(
        'k2',
        { type: 'edit', file: 'diag-1', change: 'modified', addedLines: 1, removedLines: 1 },
        { session: 'session-2', run: 'run-2' }
      ),
      event(
        'k3',
        { type: 'check', check: 'unit', status: 'passed', evidence: [] },
        { session: 'session-2', run: 'run-2' }
      )
    ]
    const subjectFailure = event('e6b', {
      type: 'check',
      check: 'unit',
      status: 'failed',
      evidence: []
    })
    const events = [
      ...candidate,
      ...history().slice(0, 7),
      subjectFailure,
      compactionEvent('e7b'),
      resultEvent('e8')
    ]
    const advice = await retentionAdvice({
      events,
      session: null,
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.shadowReplay?.retrieval).toEqual({ candidates: 1, verified: 1, applicable: 1 })
  })

  it('excludes output-bearing candidates while denial authority is unknown', async () => {
    const candidateResult = event(
      'm0',
      {
        type: 'tool',
        call: 'call:m0',
        name: 'read',
        phase: 'ended',
        outcome: 'success',
        durationMs: 1
      },
      {
        session: 'session-2',
        run: 'run-2',
        context: {
          version: 1,
          result: {
            kind: 'read',
            output: 'diag-out',
            source: 'diag-1',
            revision: 'rev-1',
            characters: 8000
          }
        }
      }
    )
    const candidate = [
      candidateResult,
      event(
        'm1',
        {
          type: 'tool',
          call: 'call:m1',
          name: 'bash',
          phase: 'ended',
          outcome: 'failure',
          durationMs: 1
        },
        { session: 'session-2', run: 'run-2' }
      ),
      event(
        'm2',
        { type: 'edit', file: 'diag-1', change: 'modified', addedLines: 1, removedLines: 1 },
        { session: 'session-2', run: 'run-2' }
      ),
      event(
        'm3',
        {
          type: 'check',
          check: 'unit',
          status: 'passed',
          evidence: [{ id: 'ev-1', digest: null }]
        },
        { session: 'session-2', run: 'run-2' }
      )
    ]
    const subjectFailure = event('e6b', {
      type: 'tool',
      call: 'call:e6b',
      name: 'bash',
      phase: 'ended',
      outcome: 'failure',
      durationMs: 1
    })
    const events = [
      ...candidate,
      ...history().slice(0, 7),
      subjectFailure,
      compactionEvent('e7b'),
      resultEvent('e8')
    ]
    const advice = await retentionAdvice({
      events,
      session: null,
      pinEvidence: null,
      coverageMissing: 0
    })
    expect(advice.shadowReplay?.retrieval).toBeNull()
  })

  it('never reads retrieval candidates from after the cut', async () => {
    const candidate = [
      event(
        'n1',
        {
          type: 'tool',
          call: 'call:n1',
          name: 'bash',
          phase: 'ended',
          outcome: 'failure',
          durationMs: 1
        },
        { session: 'session-2', run: 'run-2' }
      ),
      event(
        'n2',
        { type: 'edit', file: 'diag-1', change: 'modified', addedLines: 1, removedLines: 1 },
        { session: 'session-2', run: 'run-2' }
      ),
      event(
        'n3',
        {
          type: 'check',
          check: 'unit',
          status: 'passed',
          evidence: [{ id: 'ev-1', digest: null }]
        },
        { session: 'session-2', run: 'run-2' }
      )
    ]
    const subjectFailure = event('e6b', {
      type: 'tool',
      call: 'call:e6b',
      name: 'bash',
      phase: 'ended',
      outcome: 'failure',
      durationMs: 1
    })
    const events = [...history().slice(0, 7), subjectFailure, compactionEvent('e7b'), ...candidate]
    const advice = await retentionAdvice({
      events,
      session: null,
      pinEvidence: EMPTY_EVIDENCE,
      ...PROVENANCE,
      coverageMissing: 0
    })
    expect(advice.shadowReplay?.retrieval).toBeNull()
  })
})
