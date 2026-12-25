import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import { assessCheckResult } from '@quirky/plugin-sdk/check-results'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import { bindsMemberContent, type PipelineStage } from '../domain/pipeline-schema'
import {
  assessAcceptedProof,
  cardInputs,
  changedProofBinding,
  markMovedApprovals,
  observedHeads,
  proofBindings,
  requiredProofStages,
  type AcceptedProof,
  type MemberObservations
} from '../gates/accepted-proof'
import { gateCheckExpectation, gateCheckResult } from '../gates/gate-check-result'
import { gateExpectedMembers } from '../gates/gate-expected-members'
import type { GateEvaluationSummary, GateExecutionPorts } from '../gates/gate-evaluator'
import { evaluateObservedStageGate, observeMembers } from '../gates/observed-stage-gate'
import type {
  MemberGateCheckResult,
  PipelineRunRecord,
  StageApplicability,
  StageDecisionRecord,
  StageOutputSnapshot,
  StageRunState
} from './run-state'
import type { PipelineRunStore } from './run-store'

/** What a card is bound to, and what it must tell the owner changed. */
export type StageProofBinding = Pick<StageDecisionRecord, 'inputs' | 'covers' | 'gone'> & {
  changes?: string[]
}

/** `seen` is what the gate itself read; `before` and `after` bracket the check; `noted` is for replay. */
export type StageObservations = {
  before: MemberObservations
  after: MemberObservations
  seen: MemberObservations
  noted: readonly MemberObservations[]
}

/** Any commit Pipelines reads retires the answers given on another, whatever the check's outcome. */
export function markSeenCommits(run: PipelineRunRecord, observed: StageObservations): boolean {
  return [observed.before, observed.seen, observed.after, ...observed.noted]
    .map((reads) => markMovedApprovals(run, observedHeads(reads)))
    .includes(true)
}

/** Saves that these commits were seen, for a read that no stage check will commit. */
export function retireSeenApprovals(
  runs: PipelineRunStore,
  projectKey: string,
  runId: string,
  reads: MemberObservations,
  nowIso: string
): void {
  const run = runs.getRun(projectKey, runId)
  // committing during a check would discard its result, and that check reads the commits itself.
  if (
    run?.status !== 'running' ||
    Object.values(run.stages).some((stage) => stage.status === 'checking-gate')
  ) {
    return
  }
  const expected = run.revision
  if (markMovedApprovals(run, observedHeads(reads))) {
    run.revision += 1
    run.updatedAt = nowIso
    runs.commitRun(run, expected)
  }
}

/** Runs the stage's gate, reading each workspace around it so a result is bound to what it saw. */
export async function observeStageProof(
  run: PipelineRunRecord,
  stage: PipelineStage,
  members: readonly ScopeMember[],
  gates: GateExecutionPorts,
  keepsContent: boolean
): Promise<{
  evaluation: GateEvaluationSummary
  outputs: StageOutputSnapshot[]
  observed: StageObservations
}> {
  const stageState = run.stages[stage.id]!
  const reviews = stage.gate.kind === 'reviewer'
  // a review gate reads each workspace itself, so only snapshot checks need a read first.
  const snapshots = stage.gate.kind === 'evidence' && stage.gate.check !== 'draft-pr-open'
  const first: MemberObservations = snapshots
    ? await observeMembers(run, gateExpectedMembers(stage, stageState, members), gates)
    : new Map()
  const gateReads = new Map<string, ExecutionSnapshotStateResult>()
  const { evaluation, outputs, noted } = await evaluateObservedStageGate(
    run,
    stage,
    stageState,
    members,
    gates,
    keepsContent,
    {
      ...gates,
      readWorkspaceState: async (query) => {
        const state = await gates.readWorkspaceState(query)
        const member = members.find(
          (m) => m.workspaceId === query.workspaceId && m.hostId === query.hostId
        )
        if (member) {
          gateReads.set(member.memberKey, state)
        }
        return state
      }
    }
  )
  const before = reviews ? gateReads : first
  const holds = evaluation.outcome === 'passed' || evaluation.outcome === 'needs-approval'
  // a check that doesn't pass can still show that earlier required proof no longer holds.
  const reads =
    requiredProofStages(run, stage).length > 0 ||
    (holds && evaluation.results.length > 0 && (bindsMemberContent(stage) || stage.handoffApproval))
  const after = new Map(
    reads
      ? // a lone review read is already the last one.
        await observeMembers(
          run,
          members,
          gates,
          reviews && members.length === 1 ? before : undefined
        )
      : []
  )
  for (const [memberKey, state] of after) {
    const gateRead = gateReads.get(memberKey)
    if (state.state === 'unavailable' && gateRead) {
      after.set(memberKey, gateRead)
    }
  }
  return { evaluation, outputs, observed: { before, after, seen: gateReads, noted } }
}

/** A different commit, or a clean tree that turned dirty. An unreadable read proves nothing. */
export function changedDuringCheck(
  result: MemberGateCheckResult,
  before: ExecutionSnapshotStateResult | undefined,
  after: ExecutionSnapshotStateResult | undefined
): boolean {
  if (after?.state !== 'git') {
    return false
  }
  // the result names the commit it checked, even when the opening read failed.
  const checked = result.outcome === 'verified' ? result.inputFingerprint : null
  if (checked && after.headOid && checked !== after.headOid) {
    return true
  }
  if (before?.state !== 'git') {
    return false
  }
  return (
    (!!before.headOid && !!after.headOid && before.headOid !== after.headOid) ||
    (before.dirty === false && after.dirty === true)
  )
}

/** The gate lets the stage pass, and no workspace has moved under it. */
export function holdsAfterCheck(
  { outcome, results }: GateEvaluationSummary,
  { before, after }: StageObservations
): boolean {
  return (
    (outcome === 'passed' || outcome === 'needs-approval') &&
    !results.some(
      (result) =>
        result.outcome !== 'failed' &&
        changedDuringCheck(result, before.get(result.memberKey), after.get(result.memberKey))
    )
  )
}

/**
 * Applies the closing reads to the run about to be committed: voids a result whose workspace changed
 * while others were checked, binds the rest, and reassesses earlier required proof.
 */
export function applyStageProof(
  run: PipelineRunRecord,
  stage: PipelineStage,
  evaluation: GateEvaluationSummary,
  observed: StageObservations,
  members: readonly ScopeMember[],
  nowIso: string,
  /** What a recheck has to say about earlier proof; no `change` when it failed the stage instead. */
  rechecked: readonly (Pick<AcceptedProof, 'stageId' | 'memberKey'> & { change?: string })[] = []
): { evaluation: GateEvaluationSummary; proof: StageProofBinding } {
  const { before, after } = observed
  markSeenCommits(run, observed)
  const stageState = run.stages[stage.id]!
  // each check replaces what the last one said, so an unverified commit never reads as `applies`.
  delete stageState.applicability
  if (after.size === 0) {
    return { evaluation, proof: {} }
  }
  const holds = evaluation.outcome === 'passed' || evaluation.outcome === 'needs-approval'
  let changed = false
  const results = evaluation.results.map((result) => {
    if (!holds) {
      return result
    }
    const seen = before.get(result.memberKey)
    const now = after.get(result.memberKey)
    if (result.outcome !== 'failed' && changedDuringCheck(result, seen, now)) {
      changed = true
      return {
        ...result,
        outcome: 'check-error' as const,
        reason: 'member_changed',
        diagnostic: 'The workspace changed before the check was accepted; discarded its result.'
      }
    }
    const member = members.find(
      (m) => m.memberKey === result.memberKey && m.hostId === result.hostId
    )
    if (!member || !now || !bindsMemberContent(stage)) {
      return result
    }
    const bindings = proofBindings(run, member.hostId)
    const checkResult = gateCheckResult({
      ...bindings,
      runId: run.runId,
      stage,
      stageState,
      result,
      observed: { before: seen ?? now, after: now }
    })
    // only what passed needs its inputs confirmed; anything else already says it isn't verified.
    if (result.outcome === 'verified') {
      const { applicability, reasons } = assessCheckResult(
        checkResult,
        gateCheckExpectation({
          ...bindings,
          stage,
          // saved only at the commit, so without it a pass after a failure reads as superseded.
          stageState: { ...stageState, gateResults: [...stageState.gateResults, result] },
          authorSessionIds: run.authorSessionIds,
          member,
          observed: now
        })
      )
      stageState.applicability = {
        ...stageState.applicability,
        [member.memberKey]: { applicability, reasons, at: nowIso }
      }
    }
    return { ...result, checkResult }
  })
  if (changed) {
    delete stageState.applicability
  }
  const proofs = assessAcceptedProof(run, stage, members, after).map((proof) => {
    const said = rechecked.find(
      ({ stageId, memberKey }) => stageId === proof.stageId && memberKey === proof.memberKey
    )
    return said ? { ...proof, change: said.change ?? null } : proof
  })
  storeProofs(run, proofs, members, nowIso)
  const binding = changedProofBinding(proofs)
  if (changed) {
    return {
      evaluation: {
        ...evaluation,
        outcome: 'check-error',
        results,
        reason: 'A workspace changed while the stage was being checked.'
      },
      proof: binding
    }
  }
  return {
    evaluation: { ...evaluation, results },
    proof: holds ? { inputs: cardInputs(run, stage, members, after, proofs), ...binding } : binding
  }
}

/** What the engine says of a stage's proof, with the place of the result it judged. */
export function savedApplicability(
  { gateResults }: StageRunState,
  { applicability, reasons, result }: Pick<AcceptedProof, 'applicability' | 'reasons' | 'result'>,
  nowIso: string
): StageApplicability {
  const place = result ? gateResults.indexOf(result) : -1
  return { applicability, reasons, at: nowIso, ...(place === -1 ? {} : { result: place }) }
}

/** Saves what each stage's proof is worth now, and drops workspaces that have left. */
export function storeProofs(
  run: PipelineRunRecord,
  proofs: readonly AcceptedProof[],
  members: readonly ScopeMember[],
  nowIso: string
): void {
  for (const stageId of new Set(proofs.map((proof) => proof.stageId))) {
    const state = run.stages[stageId]!
    const present = Object.entries(state.applicability ?? {}).filter(([memberKey]) =>
      members.some((member) => member.memberKey === memberKey)
    )
    const judged = proofs
      .filter((proof) => proof.stageId === stageId)
      .map((proof) => [proof.memberKey, savedApplicability(state, proof, nowIso)] as const)
    state.applicability = Object.fromEntries([...present, ...judged])
  }
}
