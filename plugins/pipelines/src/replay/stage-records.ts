import type { PipelineStage } from '../domain/pipeline-schema'
import type { OutputRecord, RequirementsRef } from '../contracts/replay-records-v2'
import type {
  MemberGateCheckResult,
  PipelineRunRecord,
  StageDecisionRecord,
  StageRunState,
  StageSessionBinding,
  StageVerdict
} from '../engine/run-state'
import { gateCheckResult, reviewerRevision } from '../gates/gate-check-result'
import { sha256Hex } from '../store/pipelines-db'
import type { ArtifactStore } from './artifact-store'
import type { WrittenRecord } from './evidence-ledger'

const GIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const unknown = (reason: string) => ({ unknown: reason })
const commitOf = (oid: string | null, reason: string) =>
  oid !== null && GIT_OID.test(oid) ? oid : unknown(reason)

function recordKey(prefix: string, runId: string, ...parts: (string | number)[]): string {
  return `${prefix}_${sha256Hex(JSON.stringify([runId, ...parts])).slice(0, 32)}`
}

export function attemptKey(runId: string, operationId: string): string {
  return recordKey('att', runId, operationId)
}

/** Shared by everything one session did in one stage, which is how its cost is split. */
export function chargeId(runId: string, stageId: string, sessionId: string): string {
  return recordKey('chg', runId, stageId, sessionId)
}

export function reviewKey(runId: string, stageId: string, index: number): string {
  return recordKey('rev', runId, stageId, index)
}

const LET_PAST: Record<string, true> = { approve: true, accept: true, skip: true }

function wasLetPast(decision: StageDecisionRecord): boolean {
  return (
    decision.state === 'settled' &&
    !decision.notApplied &&
    Object.hasOwn(LET_PAST, decision.optionId ?? '')
  )
}

type StageContext = {
  run: PipelineRunRecord
  stage: PipelineStage
  state: StageRunState
  artifacts: ArtifactStore
  requirements: RequirementsRef | null
  /** Records already written are not built again. */
  isNew: (key: string) => boolean
  attemptRound: (attemptKey: string) => number | { unknown: string } | undefined
}

/**
 * Turns what a stage's state holds into evidence records. The state only grows, so each entry's
 * place in its list is a stable key: writing the same run twice adds nothing.
 */
export function stageRecords(context: StageContext): WrittenRecord[] {
  return [
    ...launchRecords(context),
    ...outputRecords(context),
    ...checkRecords(context),
    ...reviewRecords(context),
    ...decisionRecords(context),
    ...resolutionRecords(context)
  ]
}

function launchRecords({ run, stage, state, isNew, attemptRound }: StageContext): WrittenRecord[] {
  return state.sessions.flatMap((session): WrittenRecord[] => {
    const key = recordKey('lch', run.runId, stage.id, session.sessionId)
    if (!isNew(key) || session.memberKey === null) {
      return []
    }
    return [
      {
        record: 'launch',
        key,
        at: session.startedAt,
        stageId: stage.id,
        member: { key: session.memberKey, host: session.hostId },
        attempt: session.attempt,
        // the session keeps none on a stage without rounds.
        round: session.round ?? (session.attemptKey ? attemptRound(session.attemptKey) : null) ?? 0,
        attemptKey: session.attemptKey ?? null,
        outcome: 'started',
        reason: null,
        sessionId: session.sessionId,
        model: session.model ?? unknown('not_reported_by_agent'),
        chargeId: chargeId(run.runId, stage.id, session.sessionId)
      }
    ]
  })
}

function outputsBefore(run: PipelineRunRecord, stageId: string, index: number) {
  const position = run.definition.stages.findIndex(({ id }) => id === stageId)
  return [
    ...run.definition.stages
      .slice(0, position)
      .flatMap(({ id }) => run.stages[id]?.outputSnapshots ?? []),
    ...(run.stages[stageId]?.outputSnapshots ?? []).slice(0, index)
  ]
}

function outputRecords(context: StageContext): WrittenRecord[] {
  const { run, stage, state, artifacts, isNew } = context
  return (state.outputSnapshots ?? []).flatMap((output, index): WrittenRecord[] => {
    const key = recordKey('out', run.runId, stage.id, index)
    if (!isNew(key)) {
      return []
    }
    const base = state.startingCommitByMember[output.memberKey] ?? null
    const from =
      outputsBefore(run, stage.id, index).findLast(
        ({ memberKey, head }) => memberKey === output.memberKey && head !== null
      )?.head ?? base
    const owner = { projectKey: run.projectKey, runId: run.runId, owner: key }
    return [
      {
        record: 'output',
        key,
        at: output.at,
        stageId: stage.id,
        member: { key: output.memberKey, host: output.hostId },
        attempt: output.attempt,
        round: output.round,
        base: commitOf(base, 'no_starting_commit'),
        from: commitOf(from, 'no_starting_commit'),
        head: commitOf(output.head, 'workspace_not_observed'),
        changes: output.changes ?? unknown('workspace_not_observed'),
        diff: outputDiff(artifacts, owner, output, from),
        handoffNote: state.handoffNote
          ? artifacts.put({ ...owner, kind: 'handoff-note', audience: 'audit' }, state.handoffNote)
          : null
      }
    ]
  })
}

function outputDiff(
  artifacts: ArtifactStore,
  owner: { projectKey: string; runId: string; owner: string },
  { workspaceId, hostId, head }: NonNullable<StageRunState['outputSnapshots']>[number],
  from: string | null
): OutputRecord['diff'] {
  if (from === null || head === null || !GIT_OID.test(from) || !GIT_OID.test(head)) {
    return unknown('commits_unknown')
  }
  if (from === head) {
    return null
  }
  return artifacts.keepsContent(owner.projectKey)
    ? artifacts.expectDiff(owner, { workspaceId, hostId, from, head })
    : unknown('not_captured')
}

/** The requirement IDs a stage's checks and reviews answer for. */
export function coveredCriteria(
  requirements: RequirementsRef | null | undefined,
  stageId: string
): string[] {
  return (requirements?.criteria ?? [])
    .filter(({ stages }) => stages.length === 0 || stages.includes(stageId))
    .map(({ id }) => id)
}

/** Work and fix attempts for this member that started after one visit and before the next. */
function repairsBetween(state: StageRunState, memberKey: string, after: string, until: string) {
  return state.sessions
    .filter(
      (session) =>
        session.memberKey === memberKey &&
        session.role !== 'check' &&
        session.startedAt >= after &&
        session.startedAt <= until
    )
    .flatMap((session) => session.attemptKey ?? [])
    .slice(-64)
}

export function checkKey(runId: string, stageId: string, index: number): string {
  return recordKey('chk', runId, stageId, index)
}

function checkRecords(context: StageContext): WrittenRecord[] {
  const { run, stage, state, artifacts, requirements, isNew } = context
  return state.gateResults.flatMap((result, index): WrittenRecord[] => {
    const key = checkKey(run.runId, stage.id, index)
    if (!isNew(key)) {
      return []
    }
    const earlier = state.gateResults.findLastIndex(
      (other, at) =>
        at < index && other.memberKey === result.memberKey && other.check === result.check
    )
    const portable = portableResult(run, stage, state, result)
    return [
      {
        record: 'check',
        key,
        at: result.at,
        stageId: stage.id,
        member: { key: result.memberKey, host: result.hostId },
        attempt: result.attempt,
        round: result.round,
        detector: {
          id: portable.checkId,
          revision: stage.gate.kind === 'reviewer' ? reviewerRevision(stage) : portable.configDigest
        },
        criteria: coveredCriteria(requirements, stage.id),
        elapsedMs: result.elapsedMs ?? unknown('not_timed'),
        retryOf: earlier === -1 ? null : checkKey(run.runId, stage.id, earlier),
        repairs:
          state.rechecks?.find(({ outcome, result: at }) => outcome !== 'reused' && at === index)
            ?.repairs ??
          (earlier === -1
            ? []
            : repairsBetween(state, result.memberKey, state.gateResults[earlier]!.at, result.at)),
        // The gate itself runs no agent; a reviewer's cost is on its review.
        chargeIds: [],
        outcome: result.reason === 'timeout' ? 'timed-out' : portable.status,
        result: { ...portable, requirementRevision: requirements?.revision ?? null },
        commit: commitOf(result.inputFingerprint, 'commit_not_read'),
        runnerMs: result.runnerMs ?? unknown('not_timed'),
        review: result.review ?? null,
        output: artifacts.put(
          {
            projectKey: run.projectKey,
            runId: run.runId,
            kind: 'check-output',
            owner: key,
            audience: 'audit'
          },
          result.diagnostic
        )
      }
    ]
  })
}

function portableResult(
  run: PipelineRunRecord,
  stage: PipelineStage,
  stageState: StageRunState,
  result: MemberGateCheckResult
) {
  const notRead = { state: 'unavailable', reason: 'not_found' } as const
  const portable = gateCheckResult({
    runId: run.runId,
    stage,
    stageState,
    result,
    environment: null,
    grant: null,
    observed: result.observed ?? { before: notRead, after: notRead }
  })
  const input =
    result.checkResult?.input ??
    (result.observed
      ? portable.input
      : { kind: 'unavailable' as const, reason: 'workspace_not_observed' })
  return { ...portable, input }
}

function reviewRecords(context: StageContext): WrittenRecord[] {
  const { run, stage, state, artifacts, isNew } = context
  return state.verdicts.flatMap((verdict, index): WrittenRecord[] => {
    const key = reviewKey(run.runId, stage.id, index)
    if (!isNew(key)) {
      return []
    }
    const reviewer = reviewerOf(verdict)
    const session = state.sessions.find(({ sessionId }) => sessionId === reviewer.sessionId)
    const earlier = state.verdicts.findLastIndex(
      (other, at) =>
        at < index && other.memberKey === verdict.memberKey && !overlaps(other, verdict)
    )
    const position = {
      at: verdict.at,
      stageId: stage.id,
      member: {
        key: verdict.memberKey,
        host: verdictHost(state, verdict)
      },
      attempt: verdict.attempt ?? unknown('recorded_before_attempts'),
      round: verdict.round,
      commit: commitOf(verdict.reviewedHeadOid, 'commit_not_read')
    }
    const found = findingsOf(state, run.runId, stage.id, index)
    return [
      {
        record: 'review',
        key,
        ...position,
        detector: { id: `${stage.id}:reviewer`, revision: reviewerRevision(stage) },
        criteria: coveredCriteria(context.requirements, stage.id),
        elapsedMs: session ? reviewTime(session, verdict) : unknown(reviewer.problem),
        retryOf: earlier === -1 ? null : reviewKey(run.runId, stage.id, earlier),
        repairs:
          earlier === -1
            ? []
            : repairsBetween(state, verdict.memberKey, state.verdicts[earlier]!.at, verdict.at),
        chargeIds: session
          ? [chargeId(run.runId, stage.id, session.sessionId)]
          : unknown(reviewer.problem),
        outcome: verdict.status === 'pass' ? 'passed' : 'failed',
        sessionId: reviewer.sessionId.slice(0, 256),
        relayed: verdict.relayed,
        independence: verdict.independenceUnchecked ? 'unchecked' : 'checked',
        findings: verdict.findings
          ? found.map((finding) => finding.key)
          : unknown('recorded_before_findings'),
        summary: artifacts.put(
          {
            projectKey: run.projectKey,
            runId: run.runId,
            kind: 'review-summary',
            owner: key,
            audience: 'audit'
          },
          verdict.summary
        )
      },
      ...found.map((finding): WrittenRecord => ({
        record: 'finding',
        key: finding.key,
        ...position,
        review: key,
        findingId: finding.findingId,
        criterion: finding.criterion,
        firstReported: finding.firstReported,
        detail: finding.detail
      }))
    ]
  })
}

/** The session a verdict came from. One recorded through the tool only has the launch it named. */
function reviewerOf({ bySessionId, reporter }: StageVerdict) {
  if (reporter && 'unresolved' in reporter) {
    return { sessionId: `unresolved:${reporter.unresolved}`, problem: reporter.unresolved }
  }
  return { sessionId: reporter?.sessionId ?? bySessionId, problem: 'session_unknown' }
}

/** Two sessions judging the same work are two reviewers, not one trying again. */
function overlaps(other: StageVerdict, verdict: StageVerdict): boolean {
  // Every agent looks the same to the tool, so the launches they named come first.
  const [one, two] = [other, verdict].map(({ reporter }) =>
    reporter && 'sessionId' in reporter ? reporter.sessionId : null
  )
  const areTwoReviewers = one && two ? one !== two : other.bySessionId !== verdict.bySessionId
  return (
    areTwoReviewers &&
    other.round === verdict.round &&
    other.attempt === verdict.attempt &&
    other.reviewedHeadOid === verdict.reviewedHeadOid
  )
}

function verdictHost(state: StageRunState, verdict: StageVerdict): string {
  const named = [...state.sessions, ...(state.outputSnapshots ?? []), ...state.gateResults]
  return named.find(({ memberKey }) => memberKey === verdict.memberKey)?.hostId ?? 'local'
}

function reviewTime(session: StageSessionBinding, { at, attempt }: StageVerdict) {
  if (attempt !== undefined && attempt !== session.attempt) {
    // It was also waiting for a repair since it started.
    return unknown('started_for_earlier_attempt')
  }
  const elapsed = Date.parse(at) - Date.parse(session.startedAt)
  return elapsed >= 0 ? elapsed : unknown('clock_moved')
}

function findingsOf(state: StageRunState, runId: string, stageId: string, index: number) {
  const verdict = state.verdicts[index]
  const key = (at: number, findingId: string) => recordKey('fnd', runId, stageId, at, findingId)
  return (verdict?.findings ?? []).map((finding) => {
    const first = state.verdicts.findIndex(
      ({ memberKey, findings }, at) =>
        at < index &&
        memberKey === verdict?.memberKey &&
        findings?.some(({ findingId }) => findingId === finding.findingId)
    )
    return {
      ...finding,
      key: key(index, finding.findingId),
      firstReported: first === -1 ? null : key(first, finding.findingId)
    }
  })
}

/** Which attempt a decision was about: the last one a gate had read when it was filed. */
function decidedAttempt(state: StageRunState, decision: StageDecisionRecord) {
  return (
    state.gateResults.findLast(({ at }) => at <= decision.at)?.attempt ??
    unknown('no_check_recorded')
  )
}

function decisionRecords({ run, stage, state, isNew }: StageContext): WrittenRecord[] {
  return state.decisions.flatMap((decision): WrittenRecord[] => {
    const key = recordKey('dec', run.runId, decision.decisionId)
    if (decision.state !== 'settled' || !isNew(key)) {
      return []
    }
    return [
      {
        record: 'decision',
        key,
        at: decision.settledAt ?? decision.at,
        stageId: stage.id,
        attempt: decidedAttempt(state, decision),
        round: decision.round ?? 0,
        kind: decision.kind,
        optionId: decision.optionId,
        by: decision.by,
        overrides: wasLetPast(decision) ? unpassedVisits(run.runId, stage.id, state) : []
      }
    ]
  })
}

/** The latest visit of each detector to each member, where it isn't a pass. */
function unpassedVisits(runId: string, stageId: string, state: StageRunState): string[] {
  const latest = new Map<string, { key: string; passed: boolean }>()
  for (const [index, result] of state.gateResults.entries()) {
    latest.set(JSON.stringify(['check', result.memberKey, result.check]), {
      key: checkKey(runId, stageId, index),
      passed: result.outcome === 'verified' && result.reason !== 'reviewer_pass_relayed'
    })
  }
  for (const [index, verdict] of state.verdicts.entries()) {
    latest.set(JSON.stringify(['review', verdict.memberKey]), {
      key: reviewKey(runId, stageId, index),
      passed: verdict.status === 'pass'
    })
  }
  return [...latest.values()].flatMap(({ key, passed }) => (passed ? [] : [key])).slice(-64)
}

function resolutionRecords(context: StageContext): WrittenRecord[] {
  const { run, stage, state, isNew } = context
  const letPast = state.decisions.findLast(wasLetPast)
  return state.verdicts.flatMap((verdict, index) =>
    findingsOf(state, run.runId, stage.id, index).flatMap((finding): WrittenRecord[] => {
      const key = recordKey('res', run.runId, finding.key)
      if (!isNew(key)) {
        return []
      }
      const settled = laterReview(state, verdict, index, finding.findingId)
      if (!settled && !letPast) {
        return []
      }
      const by = settled ? state.verdicts[settled.index]! : null
      return [
        {
          record: 'resolution',
          key,
          at: by?.at ?? letPast?.settledAt ?? letPast?.at ?? verdict.at,
          stageId: stage.id,
          member: { key: verdict.memberKey, host: verdictHost(state, verdict) },
          attempt: (by ?? verdict).attempt ?? unknown('recorded_before_attempts'),
          round: (by ?? verdict).round,
          finding: finding.key,
          outcome: settled?.outcome ?? 'overridden',
          by: settled
            ? reviewKey(run.runId, stage.id, settled.index)
            : recordKey('dec', run.runId, letPast?.decisionId ?? ''),
          commit: commitOf((by ?? verdict).reviewedHeadOid, 'commit_not_read')
        }
      ]
    })
  )
}

/** A second opinion on the same commit settles nothing; a review of newer work does. */
function laterReview(
  state: StageRunState,
  verdict: StageVerdict,
  index: number,
  findingId: string
): { index: number; outcome: 'review-passed' | 'not-repeated' } | null {
  const later = state.verdicts.findIndex(
    (other, at) =>
      at > index &&
      other.memberKey === verdict.memberKey &&
      (other.round > verdict.round || other.reviewedHeadOid !== verdict.reviewedHeadOid) &&
      (other.status === 'pass' ||
        (other.findings !== undefined &&
          !other.findings.some((finding) => finding.findingId === findingId)))
  )
  return later === -1
    ? null
    : {
        index: later,
        outcome: state.verdicts[later]?.status === 'pass' ? 'review-passed' : 'not-repeated'
      }
}
