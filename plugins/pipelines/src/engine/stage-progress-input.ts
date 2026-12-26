import { isCompleteQuality } from '@quirky/plugin-sdk/budget-reservations'
import type { HandoffAllowance } from '@quirky/plugin-sdk/handoff'
import {
  comparableFailure,
  REFEREE_ATTEMPT_LIMIT,
  refereeInterventions,
  refereeSignals,
  type ProgressInput,
  type RefereeAttempt,
  type RefereeProgress
} from '@quirky/plugin-sdk/referee'
import { matchProgressEvents, type ProgressMatchEvent } from '@quirky/plugin-sdk/progress-matcher'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { RunDetail } from '../history/run-history'
import { sha256Hex } from '../store/pipelines-db'
import type {
  MemberGateCheckResult,
  PipelineRunRecord,
  StageOutputSnapshot,
  StageRunState
} from './run-state'
import { stageAttemptCap } from './stage-attempt-cap'

/** Failures that say the work could not be read, not that it is wrong. */
export const NOT_READ: ReadonlySet<string> = new Set([
  'missing_verdict',
  'verdict_from_author',
  'workspace_dirty',
  'head_changed_since_review',
  'reviewed_on_dirty_tree',
  'missing_declared_test',
  'missing_locked_test'
])

export function stageActiveMs(state: StageRunState, nowMs: number): number {
  return state.sessions.reduce((total, session, index) => {
    const end = session.endedAt ?? state.sessions[index + 1]?.startedAt
    const until = end === undefined ? nowMs : Date.parse(end)
    return total + Math.max(0, until - Date.parse(session.startedAt))
  }, 0)
}

function spentUsd(cost: RunDetail['run']['cost'] | undefined): number | null {
  return cost && isCompleteQuality(cost.quality) && cost.currency === 'USD' && cost.micros !== null
    ? Number(cost.micros) / 1_000_000
    : null
}

/** The stage's limits and what it has used of them, over all its sessions. */
export function stageAllowance(
  stage: PipelineStage,
  state: StageRunState,
  cost: RunDetail['run']['cost'] | undefined,
  nowMs: number
): HandoffAllowance {
  return {
    attempts: { limit: stageAttemptCap(stage, state), spent: state.attempts },
    activeMs: { limit: null, spent: stageActiveMs(state, nowMs) },
    costUsd: { limit: null, spent: spentUsd(cost) }
  }
}

type FailedCheck = Pick<
  MemberGateCheckResult,
  'memberKey' | 'check' | 'reason' | 'diagnostic' | 'attempt'
>

type Reading = {
  measured: boolean
  passed: number
  total: number
  /** What a reviewer named, when that is all that failed. */
  findings: ReadonlySet<string> | null
  failure: string | null
}

/** A reviewer words the same objection differently each time, so only finding names compare. */
function rejectedFor(state: StageRunState, { memberKey, attempt }: FailedCheck) {
  const verdict = state.verdicts.findLast(
    (entry) => entry.memberKey === memberKey && entry.attempt === attempt
  )
  return (verdict?.findingKeys ?? []).map((key) => key.trim()).filter(Boolean)
}

function readAttempt(state: StageRunState, attempt: number): Reading {
  // A check that errored is repeated under the same number, so only its last result counts.
  const results = [
    ...new Map(
      state.gateResults
        .filter((result) => result.attempt === attempt)
        .map((result) => [result.memberKey, result])
    ).values()
  ]
  const broken = (state.brokenProof ?? []).filter((proof) => proof.attempt === attempt)
  const failed = [...results.filter(({ outcome }) => outcome === 'failed'), ...broken]
  const measured =
    failed.length > 0 &&
    results.every(
      ({ outcome, reason }) =>
        outcome === 'verified' || (outcome === 'failed' && !NOT_READ.has(reason))
    ) &&
    broken.every(({ reason }) => reason !== 'proof_unconfirmed')
  const byReviewer = failed.every(({ check }) => check === 'reviewer')
  const findings = failed.flatMap((result) =>
    rejectedFor(state, result).map((key) => JSON.stringify([result.memberKey, key]))
  )
  const named = byReviewer ? findings : failed.map(checkFailure)
  return {
    measured,
    passed: results.length + broken.length - failed.length,
    total: results.length + broken.length,
    findings: byReviewer && findings.length > 0 ? new Set(findings) : null,
    failure:
      measured && named.length > 0 ? sha256Hex(JSON.stringify([...new Set(named)].sort())) : null
  }
}

function checkFailure({ memberKey, check, reason, diagnostic }: FailedCheck): string {
  return JSON.stringify([memberKey, check, reason, comparableFailure(diagnostic)])
}

type Best = { passed: number; findings: number }

function progressSince(before: Reading | undefined, best: Best, now: Reading): RefereeProgress {
  if (!now.measured) {
    return 'unknown'
  }
  if (!before) {
    return 'none'
  }
  if (now.passed !== before.passed) {
    return now.passed > best.passed ? 'gain' : now.passed < before.passed ? 'worse' : 'none'
  }
  if (!now.findings || !before.findings || now.findings.size === before.findings.size) {
    return 'none'
  }
  if ([...now.findings].every((finding) => before.findings?.has(finding))) {
    return now.findings.size < best.findings ? 'gain' : 'none'
  }
  return [...before.findings].every((finding) => now.findings?.has(finding)) ? 'worse' : 'none'
}

type Commits = Map<string, string | null>

function commitsAt(snapshots: readonly StageOutputSnapshot[], attempt: number): Commits {
  return new Map(
    snapshots
      .filter((snapshot) => snapshot.attempt === attempt)
      .map(({ memberKey, head, changes }) => [memberKey, changes === 'uncommitted' ? null : head])
  )
}

/** Checks read the commit. Null when a member had none to compare, or files beside it. */
function changedSince(before: Commits, now: Commits): boolean | null {
  const pairs = [...now].map(([memberKey, head]) => [before.get(memberKey) ?? null, head])
  if (pairs.some(([from, to]) => from && to && from !== to)) {
    return true
  }
  return pairs.length > 0 && pairs.every(([from, to]) => from && to) ? false : null
}

function progressAttempts(state: StageRunState): RefereeAttempt[] {
  const snapshots = state.outputSnapshots ?? []
  let commits: Commits = new Map(Object.entries(state.startingCommitByMember))
  let before: Reading | undefined
  let best: Best = { passed: -1, findings: Infinity }
  return Array.from({ length: state.attempts }, (_, index) => {
    const attempt = index + 1
    const reading = readAttempt(state, attempt)
    const now = commitsAt(snapshots, attempt)
    const entry: RefereeAttempt = {
      attempt: String(attempt),
      input:
        now.size > 0 && [...now.values()].every(Boolean)
          ? `commits:${sha256Hex(JSON.stringify([...now].sort()))}`
          : null,
      changed: changedSince(commits, now),
      // Pipelines keeps no record of which files an attempt touched.
      approach: null,
      progress: progressSince(before, best, reading),
      failure: reading.failure,
      checks: reading.measured ? { passed: reading.passed, total: reading.total } : null,
      checkpoint: null
    }
    commits = now
    if (reading.measured) {
      before = reading
      best = {
        passed: Math.max(best.passed, reading.passed),
        findings: Math.min(
          reading.passed > best.passed ? Infinity : best.findings,
          reading.findings?.size ?? Infinity
        )
      }
    }
    return entry
  }).slice(-REFEREE_ATTEMPT_LIMIT)
}

/** A stage's attempts as matcher events, so the shared matcher judges the same sanitized sequence live and in replay. */
function stageSignalEvents(
  attempts: readonly RefereeAttempt[],
  scope: string
): ProgressMatchEvent[] {
  return attempts.map((attempt) => ({
    id: `stage-${attempt.attempt}`,
    kind: 'check',
    scope,
    actor: 'agent',
    at: null,
    attempt: attempt.attempt,
    input: attempt.input,
    command: attempt.failure,
    approach: attempt.approach,
    outcome:
      attempt.progress === 'gain' || attempt.progress === 'small-gain'
        ? 'succeeded'
        : attempt.progress === 'unknown'
          ? 'unknown'
          : 'failed',
    errorSignature: attempt.failure,
    materialChange: attempt.changed,
    checkDelta:
      attempt.progress === 'worse'
        ? 'worse'
        : attempt.progress === 'gain'
          ? 'improved'
          : attempt.progress === 'unknown'
            ? 'unknown'
            : 'unchanged',
    costUsd: null,
    intent: null,
    phase: null
  }))
}

/**
 * What a stage's failed attempts have shown, in the form every referee reads. It names checks,
 * findings and output by digest only, so nothing written for people or evaluators travels with it.
 */
export function stageProgressInput(
  run: PipelineRunRecord,
  stage: PipelineStage,
  state: StageRunState,
  allowance: HandoffAllowance,
  nowMs: number
): ProgressInput {
  const attempts = progressAttempts(state)
  const subject = `stage:${sha256Hex(JSON.stringify([run.runId, stage.id]))}`
  const objective = `definition:${run.definitionRevision}`
  const sourceScope = sha256Hex(subject)
  const signals = refereeSignals(
    matchProgressEvents(stageSignalEvents(attempts, sourceScope)).findings,
    attempts.map(({ attempt }) => attempt),
    sourceScope,
    { subject, objective }
  )
  return {
    version: 1,
    at: nowMs,
    subject,
    objective,
    attempts,
    approaches: null,
    ...(signals.length > 0 ? { signals } : {}),
    interventions: refereeInterventions(state.referee ?? []),
    restorable: null,
    waiting: null,
    remaining: attempts.at(-1)?.checks ?? null,
    elapsedMs: stageActiveMs(state, nowMs),
    allowance
  }
}
