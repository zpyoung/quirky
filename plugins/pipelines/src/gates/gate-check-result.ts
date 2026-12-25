import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import {
  CHECK_RESULT_VERSION,
  type CheckExpectation,
  type CheckInput,
  type CheckResult,
  type CheckStatus
} from '@quirky/plugin-sdk/check-results'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { MemberGateCheckResult, StageRunState } from '../engine/run-state'
import { sha256Hex } from '../store/pipelines-db'
import { evidenceGateCommand, reviewVerdictDigest, type GateCommand } from './gate-member-results'

/** What the engine can't see for itself; null means unknown (environment) or none (grant). */
export type GateCheckBindings = Pick<CheckExpectation, 'environment' | 'grant'> & {
  /** Set only while a run's checks answer for approved requirements. */
  requirementRevision?: string
}

function unavailableInput(reason: string): CheckInput {
  return { kind: 'unavailable', reason }
}

/** The host reports no content digest, so only a clean checkout has a known input. */
function workspaceInput(
  stage: PipelineStage,
  state: ExecutionSnapshotStateResult,
  base: string | null
): CheckInput {
  // The pull request's live state is what this check reads, and no binding carries it.
  if (stage.gate.kind === 'evidence' && stage.gate.check === 'draft-pr-open') {
    return unavailableInput('review_state_unbound')
  }
  return contentInput(state, base)
}

function contentInput(state: ExecutionSnapshotStateResult, base: string | null): CheckInput {
  if (state.state === 'unavailable') {
    return unavailableInput(state.reason)
  }
  if (state.state === 'folder') {
    return unavailableInput('folder_manifest_unknown')
  }
  if (!state.headOid) {
    return unavailableInput('unborn_head')
  }
  if (state.dirty) {
    return unavailableInput('dirty_content_unknown')
  }
  return { kind: 'git-worktree', base, head: state.headOid, changes: 'clean' }
}

/** Why no check could name what a workspace holds, or null for a clean commit. */
export function unconfirmedReason(state: ExecutionSnapshotStateResult): string | null {
  const input = contentInput(state, null)
  return input.kind === 'unavailable' ? input.reason : null
}

function baseOid(stage: PipelineStage, stageState: StageRunState, memberKey: string) {
  return stage.gate.kind === 'evidence' && stage.gate.check === 'fails-at-base-passes-now'
    ? (stageState.startingCommitByMember[memberKey] ?? stageState.lockedTest?.commitOid ?? null)
    : null
}

/** What the reviewers of this stage were set up with. */
export function reviewerRevision({ skill, prompt, cast, rounds }: PipelineStage): string {
  return sha256Hex(JSON.stringify([skill, prompt, cast, rounds]))
}

function testDigest(
  stage: PipelineStage,
  stageState: StageRunState,
  command: GateCommand | null
): string {
  if (stage.gate.kind === 'reviewer') {
    return reviewerRevision(stage)
  }
  const locked =
    stage.gate.kind === 'evidence' && stage.gate.check === 'fails-at-base-passes-now'
      ? stageState.lockedTest
      : null
  return sha256Hex(
    JSON.stringify([
      command?.command ?? null,
      locked?.testFilePath ?? null,
      locked?.contentsSha256 ?? null,
      // Only when set, so results recorded before members had folders keep their digest.
      ...(command?.cwd ? [command.cwd] : [])
    ])
  )
}

/** A review also belongs to its round and verdict; an unknown verdict never certifies. */
function configDigest(
  stage: PipelineStage,
  round: number,
  verdictDigest: string | undefined
): string | null {
  if (stage.gate.kind !== 'reviewer') {
    return sha256Hex(JSON.stringify(stage.gate))
  }
  return verdictDigest === undefined
    ? null
    : sha256Hex(JSON.stringify([stage.gate, round, verdictDigest]))
}

export function gateCheckName(stage: PipelineStage): string {
  return stage.gate.kind === 'evidence' ? stage.gate.check : stage.gate.kind
}

/** Whether this member's locked test was already seen to fail at the base these results name. */
export function hasProvenBaseFailure(input: Parameters<typeof gateCheckExpectation>[0]): boolean {
  const expected = gateCheckExpectation(input)
  const base = baseOid(input.stage, input.stageState, input.member.memberKey)
  return input.stageState.gateResults.some(
    ({ checkResult, reason }) =>
      // the current commit is only checked once the base has failed.
      (reason === 'check_verified' || reason === 'check_failed') &&
      base !== null &&
      checkResult?.input.kind === 'git-worktree' &&
      checkResult.input.base === base &&
      checkResult.checkId === expected.checkId &&
      checkResult.member.key === expected.member.key &&
      checkResult.member.host === expected.member.host &&
      checkResult.testDigest === expected.testDigest &&
      checkResult.configDigest === expected.configDigest &&
      checkResult.environment === expected.environment
  )
}

/** What a result must be bound to in order to certify this member now. */
export function gateCheckExpectation(
  input: GateCheckBindings & {
    stage: PipelineStage
    stageState: StageRunState
    authorSessionIds: readonly string[]
    member: ScopeMember
    observed: ExecutionSnapshotStateResult
  }
): CheckExpectation {
  const { stage, stageState, member } = input
  const command =
    stage.gate.kind === 'evidence' && stage.gate.check !== 'draft-pr-open'
      ? evidenceGateCommand(stage.gate, stageState, member.memberKey)
      : null
  const check = gateCheckName(stage)
  // Per member, so another member's failure doesn't supersede an unchanged result.
  const attempts = stageState.gateResults
    .filter(
      (result) =>
        result.check === check &&
        result.memberKey === member.memberKey &&
        result.hostId === member.hostId
    )
    .map((result) => result.attempt)
  return {
    version: CHECK_RESULT_VERSION,
    checkId: `${stage.id}:${check}`,
    member: { key: member.memberKey, host: member.hostId },
    input: workspaceInput(stage, input.observed, baseOid(stage, stageState, member.memberKey)),
    testDigest: testDigest(stage, stageState, command),
    configDigest: configDigest(
      stage,
      stageState.round,
      reviewVerdictDigest(stageState, input.authorSessionIds, member.memberKey)
    ),
    environment: input.environment,
    requirementRevision: input.requirementRevision ?? null,
    grant: input.grant,
    attempt: attempts.length > 0 ? Math.max(...attempts) : stageState.attempts + 1
  }
}

function status({ outcome, reason }: MemberGateCheckResult): CheckStatus {
  switch (outcome) {
    case 'verified':
      // The engine sends a relayed pass to the owner, so it is not a verified pass.
      return reason === 'reviewer_pass_relayed' ? 'unavailable' : 'passed'
    case 'failed':
      return 'failed'
    case 'skipped':
    case 'waived':
      return 'skipped'
    case 'unavailable':
      return reason === 'cancelled' ? 'canceled' : 'unavailable'
    case 'check-error':
      return reason === 'member_changed' ? 'stale' : 'unavailable'
  }
}

/**
 * The recorded input is what the member held around the run, never what it holds later.
 * Both reads must be clean and at the commit the gate fingerprinted, else it is unknown.
 */
function recordedInput(
  stage: PipelineStage,
  result: MemberGateCheckResult,
  observed: { before: ExecutionSnapshotStateResult; after: ExecutionSnapshotStateResult },
  base: string | null
): CheckInput {
  const before = workspaceInput(stage, observed.before, base)
  const after = workspaceInput(stage, observed.after, base)
  if (before.kind !== 'git-worktree') {
    return before
  }
  if (after.kind !== 'git-worktree') {
    return after
  }
  return before.head === after.head && before.head === result.inputFingerprint
    ? before
    : unavailableInput('run_input_unconfirmed')
}

/** A gate result as the portable value, holding digests in place of its command and output. */
export function gateCheckResult(
  input: GateCheckBindings & {
    runId: string
    stage: PipelineStage
    stageState: StageRunState
    result: MemberGateCheckResult
    observed: { before: ExecutionSnapshotStateResult; after: ExecutionSnapshotStateResult }
  }
): CheckResult {
  const { stage, stageState, result } = input
  const reference = sha256Hex(
    JSON.stringify([input.runId, stage.id, result.memberKey, result.attempt, result.round])
  )
  return {
    version: CHECK_RESULT_VERSION,
    checkId: `${stage.id}:${result.check}`,
    member: { key: result.memberKey, host: result.hostId },
    input: recordedInput(
      stage,
      result,
      input.observed,
      baseOid(stage, stageState, result.memberKey)
    ),
    testDigest: testDigest(
      stage,
      stageState,
      result.command === null ? null : { command: result.command, cwd: result.cwd ?? null }
    ),
    configDigest: configDigest(stage, result.round, result.reviewVerdictDigest),
    environment: input.environment,
    requirementRevision: input.requirementRevision ?? null,
    grant: input.grant,
    attempt: result.attempt,
    status: status(result),
    reason: result.outcome === 'waived' ? 'owner_waived' : result.reason,
    observedAt: result.at,
    evidence: [{ id: `gate_${reference.slice(0, 32)}`, digest: sha256Hex(result.diagnostic) }]
  }
}
