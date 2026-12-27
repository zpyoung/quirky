import {
  deriveTraceAttemptFacts,
  TRACE_ALTERNATING_FAILURES,
  TRACE_REPEATED_FAILURE,
  TRACE_REPEATED_TOOL_FAILURE,
  type TraceAttemptFacts
} from '../../packages/plugin-sdk/trace-patterns.js'
import { retrievalEvidence } from './trace-retrieval-evidence'
import type { ProgressFinding } from '../../packages/plugin-sdk/progress-matcher.js'
import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { isTrajectoryUnknown } from '../../packages/plugin-sdk/trajectory'
import type { LoopAttemptFinding } from '../../shared/fork-loops/loop-attempt-signals'
import {
  freezeShadowSnapshot,
  type ShadowRecording
} from '../../shared/adaptive-shadow/shadow-recording'
import { proposeShadowAction } from '../../shared/adaptive-shadow/shadow-ranking'
import { recordShadowOutcome } from '../../shared/adaptive-shadow/shadow-outcome'
import {
  retentionShadowValue,
  type RetentionRecommendation
} from '../../shared/adaptive-shadow/shadow-retention'
import type { ShadowSubject } from '../../shared/adaptive-shadow/shadow-snapshot'
import type { TraceRetentionAdvice } from '../../shared/trace-cost'
import { PiRpcProgressRecovery } from '../pi/rpc-progress-recovery'
import type { PiRpcProgressObserver } from '../pi/rpc-progress-observer'
import {
  compareShadowWithGuidanceModes,
  type GuidanceBoundary
} from '../pi/rpc-shadow-mode-comparison'

type Replay = NonNullable<TraceRetentionAdvice['shadowReplay']>

const CLEARED_BY: Record<LoopAttemptFinding['signal'], LoopAttemptFinding['clearedBy']> = {
  stagnation: ['gain', 'steer-or-edit', 'new-scope', 'new-input', 'healthy-sample'],
  alternation: [
    'gain',
    'steer-or-edit',
    'new-approach',
    'new-scope',
    'new-input',
    'healthy-sample'
  ],
  'diminishing-returns': ['larger-gain', 'new-scope', 'new-input', 'healthy-sample'],
  regression: ['recovery', 'restore', 'new-scope', 'new-input', 'healthy-sample'],
  fixation: ['new-approach', 'gain', 'new-scope', 'new-input', 'healthy-sample'],
  'objective-drift': ['in-scope-work', 'new-scope']
}

function findingOf(
  signal: LoopAttemptFinding['signal'],
  basis: LoopAttemptFinding['evidence']['basis'],
  minimumWindow: number,
  facts: TraceAttemptFacts,
  objectiveRevision: string | null,
  events: string[] = facts.failureIds
): { finding: LoopAttemptFinding; events: string[] } {
  return {
    finding: {
      version: 1,
      signal,
      scope: {
        objectiveRevision: objectiveRevision ?? 'unknown',
        queueItemId: null,
        measureDefinition: null
      },
      confidence: 'medium',
      evidence: { basis, attempts: [], reference: null, latest: null },
      minimumWindow,
      missingEvidence: [],
      clearedBy: CLEARED_BY[signal],
      olderAttemptsDropped: 0
    },
    events
  }
}

/** The repeated tool failures behind the tool finding, from this attempt's own events. Host-side
 *  only: trace facts carry check failure ids, so the tool evidence is bound here, never in facts. */
function toolFailureEvidence(before: readonly TrajectoryEvent[], subject: ShadowSubject): string[] {
  const byTool = new Map()
  let best: string[] = []
  for (const event of before) {
    if (
      event.type !== 'tool' ||
      event.phase !== 'ended' ||
      isTrajectoryUnknown(event.outcome) ||
      event.outcome !== 'failure' ||
      isTrajectoryUnknown(event.name) ||
      event.scope.session !== subject.session ||
      event.scope.run !== subject.run ||
      event.scope.attempt !== subject.attempt
    ) {
      continue
    }
    const ids = byTool.get(event.name) ?? []
    ids.push(event.id)
    byTool.set(event.name, ids)
    if (ids.length === 2 && best.length === 0) {
      best = ids
    }
  }
  return best
}

function shadowFindings(
  facts: TraceAttemptFacts,
  objectiveRevision: string | null,
  toolEvents: string[]
): { finding: LoopAttemptFinding; events: string[] }[] {
  const findings: { finding: LoopAttemptFinding; events: string[] }[] = []
  for (const signal of facts.signals) {
    if (signal.presence !== 'present') {
      continue
    }
    if (signal.pattern.id === TRACE_REPEATED_FAILURE.id) {
      findings.push(findingOf('fixation', 'failure-signature', 2, facts, objectiveRevision))
    } else if (signal.pattern.id === TRACE_REPEATED_TOOL_FAILURE.id) {
      findings.push(
        findingOf('fixation', 'failure-signature', 2, facts, objectiveRevision, toolEvents)
      )
    } else if (signal.pattern.id === TRACE_ALTERNATING_FAILURES.id) {
      findings.push(findingOf('alternation', 'check-outcome', 3, facts, objectiveRevision))
    }
  }
  return findings
}

function progressFindings(
  facts: TraceAttemptFacts,
  scope: string,
  attempt: string,
  toolEvents: string[]
): ProgressFinding[] {
  if (facts.failureIds.length === 0) {
    return []
  }
  const base = {
    version: 1 as const,
    scope,
    actor: 'agent' as const,
    status: 'open' as const,
    reason: 'trace_facts_replay',
    confidence: facts.failureIds.length >= 3 ? ('high' as const) : ('medium' as const),
    evidence: facts.failureIds,
    attempts: [attempt],
    missingEvidence: facts.isComplete ? [] : ['coverage_incomplete'],
    count: facts.failureIds.length,
    firstIndex: 0,
    lastIndex: facts.failureIds.length - 1,
    resolution: null
  }
  const findings: ProgressFinding[] = []
  for (const signal of facts.signals) {
    if (signal.presence !== 'present') {
      continue
    }
    if (signal.pattern.id === TRACE_REPEATED_FAILURE.id) {
      findings.push({ ...base, pattern: 'identical-failure-retry' })
    } else if (signal.pattern.id === TRACE_REPEATED_TOOL_FAILURE.id) {
      findings.push({ ...base, pattern: 'identical-failure-retry', evidence: toolEvents })
    } else if (signal.pattern.id === TRACE_ALTERNATING_FAILURES.id) {
      findings.push({ ...base, pattern: 'alternation' })
    }
  }
  return findings
}

/** Tool calls this attempt started and never ended by the cut, counted from the prefix itself. */
function openToolCalls(before: readonly TrajectoryEvent[], subject: ShadowSubject): number {
  const phases = new Map()
  for (const event of before) {
    if (
      event.type !== 'tool' ||
      event.scope.session !== subject.session ||
      event.scope.run !== subject.run ||
      event.scope.attempt !== subject.attempt
    ) {
      continue
    }
    phases.set(event.call, event.phase)
  }
  return [...phases.values()].filter((phase) => phase === 'started').length
}

async function guidanceReplay(
  result: ReturnType<typeof proposeShadowAction>,
  facts: TraceAttemptFacts,
  subject: ShadowSubject,
  before: readonly TrajectoryEvent[]
): Promise<Replay['guidance']> {
  const findings = progressFindings(
    facts,
    subject.session,
    subject.attempt,
    toolFailureEvidence(before, subject)
  )
  const scope = subject.session
  let stopped = false
  let pending = false
  for (const event of before) {
    if (event.type === 'intervention' && event.action === 'stop') {
      stopped = true
    }
    if (event.type === 'intervention' && (event.action === 'answer' || event.action === 'steer')) {
      stopped = false
    }
    if (event.type === 'check') {
      pending = event.status === 'pending'
    }
  }
  const boundaries: GuidanceBoundary[] = []
  for (const mode of ['observe', 'advise'] as const) {
    // SAFETY: PiRpcProgressRecovery reads only findings, openCalls and objectiveScope here;
    // the replay supplies exactly those from the derived trace facts.
    const observer = {
      findings: () => findings,
      openCalls: () => openToolCalls(before, subject),
      objectiveScope: () => scope
    } as unknown as PiRpcProgressObserver
    const recovery = new PiRpcProgressRecovery({
      observer,
      mode,
      announce: () => undefined,
      guard: async () => ({ stopped, mode, scope, verificationPending: pending }),
      now: () => facts.startedAt,
      cooldownMs: 0
    })
    const decision = await recovery.atBoundary({
      working: false,
      stopped,
      ended: false,
      compacting: false
    })
    boundaries.push({
      id: `replay-${mode}`,
      session: subject.session,
      run: subject.run,
      attempt: subject.attempt,
      mode,
      decision
    })
  }
  const comparison = compareShadowWithGuidanceModes([result], boundaries)
  return {
    matched: comparison.matched,
    agreed: comparison.agreed,
    disagreed: comparison.disagreed,
    pairs: comparison.pairs.map(({ shadow, mode, step, count }) => ({ shadow, mode, step, count }))
  }
}

function takenFrom(after: readonly TrajectoryEvent[], offset: number): unknown {
  for (let index = 0; index < after.length; index += 1) {
    const event = after[index]
    if (event === undefined) {
      continue
    }
    const by =
      event.actor.kind === 'user'
        ? 'user'
        : event.actor.kind === 'agent' || event.actor.kind === 'subagent'
          ? 'agent'
          : 'host'
    if (
      event.type === 'compaction' &&
      !isTrajectoryUnknown(event.outcome) &&
      event.outcome === 'success'
    ) {
      return { position: offset + index, action: 'fresh_context', by, events: [event.id] }
    }
    if (event.type === 'intervention') {
      return {
        position: offset + index,
        action: event.action === 'stop' ? 'abstain' : 'continue',
        by,
        events: [event.id]
      }
    }
    if (event.type === 'settlement' && (event.target === 'attempt' || event.target === 'run')) {
      return { position: offset + index, action: 'continue', by, events: [event.id] }
    }
  }
  return { unknown: 'not_reported' }
}

/**
 * Offline replay at the compaction cut, from events a granted read already bounded. The shadow
 * proposal sees only the prefix; what happened after is recorded separately and never feeds it.
 * The trace producer records no waits, cooldowns, budget or host capabilities, so those inputs
 * stay unknown and interventions fail closed in the policy; the gaps are named in `missing`.
 * A completed compaction proves compaction happened, never that a fresh-context reset is
 * supported, budgeted or authorized at this cut.
 * `deniedOutputs` are stored output handles the caller knows are denied: any of them appearing
 * in the snapshot refuses the replay instead of feeding the policy denied evidence.
 */
export async function shadowReplay({
  before,
  after,
  recommendation,
  coverageMissing,
  deniedOutputs
}: {
  before: readonly TrajectoryEvent[]
  after: readonly TrajectoryEvent[]
  recommendation: RetentionRecommendation
  coverageMissing: number
  deniedOutputs?: { forEach(callback: (value: string) => void): void } | null
}): Promise<Replay> {
  const missing: string[] = [
    'waits_evidence_unavailable',
    'cooldowns_evidence_unavailable',
    'budget_evidence_unavailable',
    'capabilities_evidence_unavailable'
  ]
  const cut = before.at(-1)
  const at = cut !== undefined && !isTrajectoryUnknown(cut.observedAt) ? cut.observedAt : null
  if (cut === undefined || at === null) {
    return {
      proposed: null,
      reason: 'no_dated_compaction',
      takenAction: null,
      takenBy: null,
      nextStatus: null,
      guidance: null,
      model: null,
      retrieval: null,
      missing: ['compaction_time_unknown']
    }
  }
  const { scope } = cut
  const subject: ShadowSubject = {
    project: scope.project,
    host: scope.host,
    run: scope.run,
    session: scope.session,
    attempt: scope.attempt,
    queueItem: null,
    iteration: { n: before.length - 1, attempt: 1 }
  }
  const facts = deriveTraceAttemptFacts(before, scope.attempt, scope.run)
  if (facts === null) {
    missing.push('no_trace_facts')
  }
  const objectiveRevision =
    scope.objectiveRevision !== null && !isTrajectoryUnknown(scope.objectiveRevision)
      ? scope.objectiveRevision
      : null
  const position = before.length - 1
  const retrieval = retrievalEvidence(before, subject, scope, deniedOutputs, at)
  if (retrieval === null) {
    missing.push('retrieval_evidence_unavailable')
  }
  if (deniedOutputs === undefined || deniedOutputs === null) {
    missing.push('denial_evidence_unavailable')
  }
  const inputs: ShadowRecording['inputs'][number][] = [
    { name: 'retention', position, value: retentionShadowValue(recommendation) },
    { name: 'losses', position, value: { count: coverageMissing } }
  ]
  if (retrieval !== null) {
    inputs.push({ name: 'retrieval', position, value: retrieval.value })
  }
  if (objectiveRevision !== null) {
    inputs.push({ name: 'objective', position, value: { revision: objectiveRevision } })
  }
  if (facts !== null) {
    const findings = shadowFindings(facts, objectiveRevision, toolFailureEvidence(before, subject))
    if (findings.length > 0) {
      inputs.push({ name: 'findings', position, value: findings })
    }
  }
  const steering = before
    .filter(
      (event) =>
        event.type === 'intervention' &&
        (event.actor.kind === 'user' || event.actor.kind === 'unknown') &&
        (event.action === 'steer' || event.action === 'stop')
    )
    .slice(0, 32)
    .map((event) => ({
      id: event.id,
      kind:
        event.type === 'intervention' && event.action === 'stop'
          ? ('stop' as const)
          : ('steer' as const),
      events: [event.id]
    }))
  if (steering.length > 0) {
    inputs.push({ name: 'steering', position, value: steering })
  }
  const recording: ShadowRecording = {
    log: scope.session,
    deliveries: before.map((event, index) => ({ position: index, event })),
    inputs
  }
  const deniedList: string[] = []
  deniedOutputs?.forEach((value) => deniedList.push(value))
  const result = proposeShadowAction(freezeShadowSnapshot(recording, { position, at, subject }), {
    withheld: new Set(deniedList)
  })
  const retrievalSummary =
    retrieval === null
      ? null
      : {
          candidates: retrieval.candidates,
          verified: retrieval.verified,
          applicable: retrieval.applicable
        }
  if (result.status === 'refused') {
    return {
      proposed: null,
      reason: result.reason,
      takenAction: null,
      takenBy: null,
      nextStatus: null,
      guidance: null,
      model: facts?.model ?? null,
      retrieval: retrievalSummary,
      missing: [...missing, 'shadow_refused']
    }
  }
  const later = after.map((event, index) => ({ position: before.length + index, event }))
  const outcome = recordShadowOutcome(result.proposal, {
    taken: takenFrom(after, before.length),
    later
  })
  const recorded = outcome.status === 'recorded' ? outcome.outcome : null
  return {
    proposed: result.proposal.proposed,
    reason: result.proposal.reason,
    takenAction:
      recorded !== null && !isTrajectoryUnknown(recorded.taken) ? recorded.taken.action : null,
    takenBy: recorded !== null && !isTrajectoryUnknown(recorded.taken) ? recorded.taken.by : null,
    nextStatus:
      recorded !== null && !isTrajectoryUnknown(recorded.next) ? recorded.next.status : null,
    guidance: facts === null ? null : await guidanceReplay(result, facts, subject, before),
    model: facts?.model ?? null,
    retrieval: retrievalSummary,
    missing
  }
}
