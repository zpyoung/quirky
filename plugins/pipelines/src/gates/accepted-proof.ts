import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import {
  assessCheckResult,
  isCheckInput,
  type CheckApplicability,
  type CheckResult
} from '@quirky/plugin-sdk/check-results'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import { bindsMemberContent, type PipelineStage } from '../domain/pipeline-schema'
import { brokenProofText } from '../engine/broken-proof'
import type { MemberGateCheckResult, PipelineRunRecord } from '../engine/run-state'
import { coveredCriteria } from '../replay/stage-records'
import { sha256Hex } from '../store/pipelines-db'
import { gateCheckExpectation, gateCheckName, type GateCheckBindings } from './gate-check-result'
import { gateExpectedMembers } from './gate-expected-members'

/** What each workspace held at one read, by member key. */
export type MemberObservations = ReadonlyMap<string, ExecutionSnapshotStateResult>

export type AcceptedProof = CheckApplicability & {
  stageId: string
  memberKey: string
  /** Says what changed, fails or can't be confirmed now, when nothing else covers the member. */
  change: string | null
  /** An owner's answer stands for it, whatever the check says. */
  covered: boolean
  /** The recorded result this is about. */
  result: MemberGateCheckResult | null
}

/** The host names no execution environment, so the host a snapshot ran on stands for it. */
export function proofBindings(run: PipelineRunRecord, hostId: string): GateCheckBindings {
  return {
    environment: `snapshot:${sha256Hex(hostId).slice(0, 16)}`,
    grant: run.lease ? { id: run.lease.leaseId, revision: String(run.scopeEpoch) } : null,
    ...(run.requirements ? { requirementRevision: run.requirements.revision } : {})
  }
}

/** Only a Git read names a commit; folders and failed reads prove nothing. */
export function observedHeads(observed: MemberObservations): Record<string, string> {
  return Object.fromEntries(
    [...observed].flatMap(([memberKey, state]) =>
      state.state === 'git' && state.headOid ? [[memberKey, state.headOid]] : []
    )
  )
}

export function movedMembers(
  inputs: Record<string, string> | undefined,
  heads: Record<string, string>
): string[] {
  return Object.entries(inputs ?? {}).flatMap(([memberKey, head]) =>
    heads[memberKey] && heads[memberKey] !== head ? [memberKey] : []
  )
}

/** The earlier required proof this stage must still hold before it passes, finishes or delivers. */
export function requiredProofStages(run: PipelineRunRecord, stage: PipelineStage): PipelineStage[] {
  const { stages } = run.definition
  const index = stages.findIndex((s) => s.id === stage.id)
  const delivers = stage.gate.kind === 'evidence' && stage.gate.check === 'draft-pr-open'
  if (!stage.required && !delivers && index !== stages.length - 1) {
    return []
  }
  return stages
    .slice(0, index)
    .filter((s) => s.required && run.stages[s.id]?.status === 'passed' && bindsMemberContent(s))
}

/** Owner answers given on a stage, or on a later card that named its changed proof. */
function approvalsFor(run: PipelineRunRecord, stageId: string) {
  return Object.values(run.stages).flatMap((state) =>
    state.decisions
      .filter(
        (d) =>
          d.state === 'settled' &&
          !d.notApplied &&
          (d.optionId === 'approve' || d.optionId === 'accept') &&
          (state.stageId === stageId || d.covers?.includes(stageId))
      )
      .map((decision) => ({ decision, own: state.stageId === stageId }))
  )
}

/** Marks every owner answer whose workspace has since been seen at another commit. */
export function markMovedApprovals(run: PipelineRunRecord, heads: Record<string, string>): boolean {
  let marked = false
  for (const state of Object.values(run.stages)) {
    for (const decision of state.decisions) {
      const moved = decision.state === 'settled' ? movedMembers(decision.inputs, heads) : []
      const added = moved.filter((memberKey) => !decision.staleMembers?.includes(memberKey))
      if (added.length > 0) {
        decision.staleMembers = [...(decision.staleMembers ?? []), ...added]
        marked = true
      }
    }
  }
  return marked
}

const inputHead = (input: unknown): string | null =>
  isCheckInput(input) && input.kind === 'git-worktree' ? input.head : null

/** The commits the workspace's bound results were checked at, oldest first. */
export function recordedHeads(
  results: readonly MemberGateCheckResult[],
  memberKey: string
): string[] {
  return results.flatMap(({ checkResult, ...result }) =>
    result.memberKey === memberKey ? (inputHead(checkResult?.input) ?? []) : []
  )
}

/** The proof says why it doesn't pass, and not that it is about something else. */
function isAboutTheseInputs({ applicability, reasons }: CheckApplicability): boolean {
  return applicability === 'applies' || !!reasons[0]?.startsWith('status_')
}

/** Whether a stage's result on this member still counts for what the member holds now. */
export function machineProof(
  run: PipelineRunRecord,
  stage: PipelineStage,
  member: ScopeMember,
  observed: ExecutionSnapshotStateResult
): CheckApplicability & { head: string | null; result: MemberGateCheckResult | null } {
  const stageState = run.stages[stage.id]!
  const check = gateCheckName(stage)
  const records = stageState.gateResults.filter(
    (r) => r.check === check && r.memberKey === member.memberKey && r.hostId === member.hostId
  )
  const expectation = gateCheckExpectation({
    ...proofBindings(run, member.hostId),
    stage,
    stageState,
    authorSessionIds: run.authorSessionIds,
    member,
    observed
  })
  // a stage that rechecks its work can return to a commit it has already checked.
  const assess = (recorded: CheckResult) =>
    assessCheckResult(
      recorded,
      stage.recheck ? { ...expectation, attempt: recorded.attempt } : expectation
    )
  const again = stage.recheck
    ? records.findLast((r) => r.checkResult && isAboutTheseInputs(assess(r.checkResult)))
    : undefined
  const record = again ?? records.at(-1) ?? null
  if (!record?.checkResult) {
    // only a run that records proof can tell a workspace added later from an older run's silence.
    const added = !record && stageState.gateResults.some((r) => r.checkResult)
    return added
      ? { applicability: 'stale', reasons: ['missing_record'], head: null, result: null }
      : { applicability: 'unavailable', reasons: ['unrecorded_input'], head: null, result: record }
  }
  const recorded = record.checkResult
  const head = inputHead(recorded.input)
  const verdict = assess(recorded)
  // a record this version can't read says nothing, including which commit it was about.
  if (verdict.reasons.some((r) => r === 'unsupported_version' || r.startsWith('malformed_'))) {
    return { ...verdict, head: null, result: record }
  }
  // a later uncommitted file doesn't hide that the commit itself moved.
  if (head && observed.state === 'git' && observed.headOid && observed.headOid !== head) {
    return { applicability: 'stale', reasons: ['input_changed'], head, result: record }
  }
  return { ...verdict, head, result: record }
}

/** A repeat doesn't undo that its stage passed, so the last result of one needn't be a pass. */
function lastSaid(stage: PipelineStage, result: MemberGateCheckResult | null): string {
  if (!stage.recheck || !result || result.outcome === 'verified') {
    return 'was accepted'
  }
  return result.outcome === 'failed' ? 'failed' : 'was last checked'
}

function changeText(
  stage: PipelineStage,
  member: ScopeMember,
  { said, from }: { said: string; from: string | null },
  to: string | undefined,
  reasons: readonly string[]
): string {
  if (reasons.includes('missing_record')) {
    return `${stage.name} never checked ${member.label}.`
  }
  if (from && to && from !== to) {
    return `${stage.name} ${said} at ${from.slice(0, 8)}, but ${member.label} is now at ${to.slice(0, 8)}.`
  }
  return reasons.includes('approval_input_changed')
    ? `${stage.name} was approved before ${member.label} changed, so that approval no longer counts.`
    : `The ${stage.name} result no longer matches ${member.label}.`
}

/** What a stage that repeats its check has to show for work it neither passed nor saw change. */
function unprovenText(
  run: PipelineRunRecord,
  stage: PipelineStage,
  memberKey: string,
  { result, head, reasons }: ReturnType<typeof machineProof>,
  now: string | undefined
): string {
  // an uncommitted file on top doesn't undo a failure at the commit itself.
  const failed =
    reasons.includes('status_failed') || (result?.outcome === 'failed' && !!now && head === now)
  return brokenProofText(run, {
    stageId: stage.id,
    memberKey,
    inputFingerprint: (failed ? result?.inputFingerprint : now) ?? null,
    reason: failed ? 'check_failed' : 'proof_unconfirmed',
    requirements: coveredCriteria(run.requirements, stage.id)
  })
}

/** A folder has no commit to compare, so the owner's answer stands until its check runs again. */
function answeredSince(
  approvals: ReturnType<typeof approvalsFor>,
  result: MemberGateCheckResult | null
): boolean {
  return approvals.some(({ decision, own }) =>
    result ? (decision.settledAt ?? decision.at) >= result.at : !own
  )
}

/** Proof recorded only on workspaces the workstream no longer has, such as the locked test's. */
function goneMemberProof(
  run: PipelineRunRecord,
  stage: PipelineStage,
  approvals: ReturnType<typeof approvalsFor>
): AcceptedProof[] {
  const recorded = run.stages[stage.id]!.gateResults.filter((r) => r.checkResult)
  return [...new Set(recorded.map((r) => r.memberKey))].map((memberKey) => ({
    stageId: stage.id,
    memberKey,
    applicability: 'stale',
    reasons: ['member_missing'],
    change: approvals.some((a) => a.decision.gone?.includes(memberKey))
      ? null
      : `${stage.name} was checked on ${memberKey}, which is no longer in the workstream.`,
    covered: approvals.some((a) => a.decision.gone?.includes(memberKey)),
    result: null
  }))
}

/**
 * Reassesses earlier required proof against what each workspace holds now. An owner's approval of
 * the current commit answers for it; one given before a change never does again.
 */
export function assessAcceptedProof(
  run: PipelineRunRecord,
  stage: PipelineStage,
  members: readonly ScopeMember[],
  observed: MemberObservations
): AcceptedProof[] {
  const heads = observedHeads(observed)
  return requiredProofStages(run, stage).flatMap((prior) => {
    const approvals = approvalsFor(run, prior.id)
    const priorState = run.stages[prior.id]!
    const expected = gateExpectedMembers(prior, priorState, members)
    if (expected.length === 0 && members.length > 0) {
      return goneMemberProof(run, prior, approvals)
    }
    // only the answer that passed the stage can spoil it; a later gate pass stands on its own.
    const passedByAnswer =
      priorState.passedBy === 'approved' || priorState.passedBy === 'accepted'
        ? approvals.findLast((a) => a.own)?.decision
        : undefined
    return expected.flatMap((member): AcceptedProof[] => {
      const { memberKey } = member
      const state = observed.get(memberKey)
      if (!state) {
        return []
      }
      const now = heads[memberKey]
      const machine = machineProof(run, prior, member, state)
      const bound = approvals.filter((a) => a.decision.inputs?.[memberKey])
      const covered =
        bound.some(
          ({ decision }) =>
            decision.inputs![memberKey] === now && !decision.staleMembers?.includes(memberKey)
        ) ||
        (!!prior.recheck && member.kind === 'folder' && answeredSince(approvals, machine.result))
      const approvalStale =
        !!passedByAnswer?.staleMembers?.includes(memberKey) &&
        !(prior.recheck && machine.applicability === 'applies')
      const applicability = approvalStale ? 'stale' : machine.applicability
      const reasons = approvalStale
        ? [...machine.reasons, 'approval_input_changed']
        : machine.reasons
      const approved = bound.at(-1)?.decision.inputs?.[memberKey]
      const last = approved
        ? { said: 'was accepted', from: approved }
        : { said: lastSaid(prior, machine.result), from: machine.head }
      const change =
        prior.recheck &&
        (reasons.includes('status_failed') || !['applies', 'stale'].includes(applicability))
          ? unprovenText(run, prior, memberKey, machine, now)
          : applicability === 'stale'
            ? changeText(prior, member, last, now, reasons)
            : null
      return [
        {
          stageId: prior.id,
          memberKey,
          applicability,
          reasons,
          change: covered ? null : change,
          covered,
          result: machine.result
        }
      ]
    })
  })
}

/** What a card says changed, and what approving it then answers for. */
export function changedProofBinding(proofs: readonly AcceptedProof[]): {
  covers?: string[]
  gone?: string[]
  changes?: string[]
} {
  const stale = proofs.filter((proof) => proof.change)
  if (stale.length === 0) {
    return {}
  }
  const gone = stale.filter((p) => p.reasons.includes('member_missing')).map((p) => p.memberKey)
  return {
    covers: [...new Set(stale.map((proof) => proof.stageId))],
    ...(gone.length > 0 ? { gone } : {}),
    changes: stale.map((proof) => proof.change!)
  }
}

/**
 * The commits a card is bound to: only workspaces its stage and the required proof under it check.
 * An uncommitted tree isn't bound, so committing that work later is no change, unless the card
 * answers for changed proof and must be remembered.
 */
export function cardInputs(
  run: PipelineRunRecord,
  stage: PipelineStage,
  members: readonly ScopeMember[],
  observed: MemberObservations,
  proofs: readonly AcceptedProof[]
): Record<string, string> {
  const named = new Set(proofs.filter((proof) => proof.change).map((proof) => proof.memberKey))
  const about = new Set(
    [stage, ...requiredProofStages(run, stage)].flatMap((s) =>
      gateExpectedMembers(s, run.stages[s.id]!, members).map((member) => member.memberKey)
    )
  )
  return observedHeads(
    new Map(
      [...observed].filter(
        ([memberKey, state]) =>
          named.has(memberKey) ||
          (about.has(memberKey) && state.state === 'git' && state.dirty === false)
      )
    )
  )
}
