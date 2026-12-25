import type { ScopeEvent, ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import {
  assessAcceptedProof,
  cardInputs,
  changedProofBinding,
  machineProof,
  markMovedApprovals,
  movedMembers,
  observedHeads,
  requiredProofStages,
  type MemberObservations
} from '../gates/accepted-proof'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { observeMembers } from '../gates/observed-stage-gate'
import type { PipelineRunRecord, StageDecisionRecord } from './run-state'
import type { WorkstreamsScopePort } from './scope-port'
import { PASSING_OPTIONS } from './skip-evaluator'
import { stageApprovalBody } from './stage-approval-text'
import { prepareStageFiling } from './stage-decision-filing'
import { savedApplicability, storeProofs } from './stage-proof'

/** What the workstream held when an answer was consumed; both empty when nothing was read. */
export type AnsweredInputs = { members: readonly ScopeMember[]; reads: MemberObservations }

const UNREAD: AnsweredInputs = { members: [], reads: new Map() }

/** Reads the workspaces before an answer that passes a stage; a failed read blocks nothing. */
export async function observeAnsweredInputs(
  deps: { scope: WorkstreamsScopePort; gates: GateExecutionPorts },
  run: PipelineRunRecord,
  event: Extract<ScopeEvent, { kind: 'scope.decision.settled' }>
): Promise<AnsweredInputs> {
  const stage = run.definition.stages.find((s) => s.id === run.currentStageId)
  const state = stage ? run.stages[stage.id] : undefined
  const asked =
    state?.filing?.decision.correlationId === event.correlationId
      ? state.filing.decision
      : state?.decisions.find((d) => d.decisionId === event.decisionId && d.state === 'pending')
  if (
    !stage ||
    !asked ||
    !PASSING_OPTIONS.includes(event.optionId ?? '') ||
    (!asked.inputs && requiredProofStages(run, stage).length === 0)
  ) {
    return UNREAD
  }
  // a failed scope read leaves the answer unconsumed, so the next sync applies it checked.
  const fetched = await deps.scope.get(run.projectKey, run.scopeId)
  if (!fetched.found) {
    return UNREAD
  }
  const { members } = fetched.snapshot
  try {
    return { members, reads: await observeMembers(run, members, deps.gates) }
  } catch (error) {
    console.error('Could not read the workspaces an answer applies to', run.runId, error)
    return UNREAD
  }
}

/** Proof this answer passes on another commit, or without a clean read, is no longer confirmed. */
function withdrawUnconfirmed(
  run: PipelineRunRecord,
  stage: PipelineStage,
  { members, reads }: AnsweredInputs,
  nowIso: string
): void {
  for (const accepted of [stage, ...requiredProofStages(run, stage)]) {
    const saved = run.stages[accepted.id]!
    const entries = saved.applicability ?? {}
    for (const [memberKey, entry] of Object.entries(entries)) {
      if (entry.applicability !== 'applies') {
        continue
      }
      const member = members.find((m) => m.memberKey === memberKey)
      if (!member && members.length > 0) {
        // it left the workstream, so this answer isn't about it.
        delete entries[memberKey]
        continue
      }
      const state = reads.get(memberKey)
      const proof =
        member && state
          ? machineProof(run, accepted, member, state)
          : { applicability: 'unavailable' as const, reasons: ['git_unreadable'], result: null }
      if (proof.applicability !== 'applies') {
        entries[memberKey] = savedApplicability(saved, proof, nowIso)
      }
    }
  }
}

/**
 * Applies what was just read to an answer that passes the stage. An approval that no longer covers
 * the work is not applied: the replacement question is put on the run here, so the same commit
 * settles one and saves the other.
 */
export function applyAnsweredProof(
  run: PipelineRunRecord,
  stage: PipelineStage,
  decision: StageDecisionRecord,
  answered: AnsweredInputs,
  nowIso: string
): 'applies' | 'input-changed' {
  const { members, reads } = answered
  const heads = observedHeads(reads)
  markMovedApprovals(run, heads)
  // a skip accepts nothing.
  const accepts = decision.optionId !== 'skip'
  const moved = accepts ? movedMembers(decision.inputs, heads) : []
  if (moved.length > 0) {
    decision.staleMembers = [...new Set([...(decision.staleMembers ?? []), ...moved])]
  }
  const assess = () => {
    const proofs = assessAcceptedProof(run, stage, members, reads)
    const uncovered = proofs.filter(
      (p) =>
        p.change &&
        (heads[p.memberKey] ||
          p.reasons.includes('member_missing') ||
          p.applicability === 'unavailable')
    )
    return { proofs, uncovered }
  }
  let { proofs, uncovered } = assess()
  // a workspace that can't be read or confirmed proves nothing, so it never voids an answer.
  const refused =
    accepts &&
    (moved.length > 0 || uncovered.some(({ applicability }) => applicability !== 'unavailable'))
  if (refused) {
    // a refused answer covers nothing, so the replacement repeats everything it was asked about.
    decision.notApplied = true
    ;({ proofs, uncovered } = assess())
  }
  storeProofs(run, proofs, members, nowIso)
  withdrawUnconfirmed(run, stage, answered, nowIso)
  if (!refused) {
    return 'applies'
  }
  const notApplied = moved.map((memberKey) => {
    const label = members.find((m) => m.memberKey === memberKey)?.label ?? memberKey
    return `You were asked about ${label} at ${decision.inputs![memberKey]!.slice(0, 8)}, but it is now at ${heads[memberKey]!.slice(0, 8)}, so your approval was not applied.`
  })
  const { changes = [], ...binding } = changedProofBinding(uncovered)
  const covers = [...new Set([...(decision.covers ?? []), ...(binding.covers ?? [])])]
  prepareStageFiling(
    run,
    stage,
    'stage-approval',
    stageApprovalBody(run, stage, [...notApplied, ...changes].join(' ')),
    [],
    nowIso,
    {
      ...binding,
      inputs: cardInputs(run, stage, members, reads, uncovered),
      ...(covers.length > 0 ? { covers } : {}),
      // Why not a paired desktop: an owner-only card refuses it, and it gave this answer.
      ...(decision.settledBy === 'liaison' || decision.by === 'paired-desktop'
        ? {}
        : { ownerOnly: true })
    },
    // the commit that settles this answer takes the next revision.
    run.revision + 1
  )
  return 'input-changed'
}
