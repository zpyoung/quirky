import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import type { PlanReviewReport } from '../../shared/fork-heimdall-objective/plan-review-schema'
import {
  carryRequirementMappings,
  evaluateRequirementCoverage,
  type RequirementCoverage
} from '../../shared/fork-heimdall-objective/requirement-coverage'
import {
  reducedRequirementIds,
  type ObjectiveDetailRequirements,
  type ObjectiveRequirement,
  type ObjectiveRequirementState,
  type RequirementMapping,
  type RequirementRequest,
  type RequirementRequestResult,
  type RequirementRevision
} from '../../shared/fork-heimdall-objective/requirement-contract'
import {
  projectRequirementReferences,
  type RequirementReferenceFilter,
  type RequirementReferenceGrant,
  type RequirementReferences
} from '../../shared/fork-heimdall-objective/requirement-references'
import { applyRevisionAmendmentPatch } from '../../shared/fork-heimdall-objective/revision-amendment'
import type { ObjectiveAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type Database from '../sqlite/sync-database'
import { objectiveResultDigest } from './execution-context'
import type { ObjectiveDatabase } from './objective-database'
import { listPlanPatches } from './objective-store-plan-patches'
import { recordPlanReviewAndRejectRoundOneTargetInTransaction } from './objective-store-plan-reviews'
import { allRows, oneRow, type ObjectiveStoreQueries } from './objective-store-queries'
import {
  requirementRepairKey,
  type ObjectiveStoreRequirementRepairs
} from './objective-store-requirement-repairs'
import type { ObjectiveStoreRequirementVerification } from './objective-store-requirement-verification'
import {
  readApprovedRequirements,
  readRequirementMappings,
  saveRequirementMappings,
  type RequirementMappingTarget
} from './objective-store-requirement-mappings'
import {
  approveRequirementProposal,
  openRequirementProposal,
  requestRequirementChange,
  requirementsUnsupportedReason,
  type ApproveRequirementsArgs,
  type ApproveRequirementsResult
} from './objective-store-requirement-proposals'
import { requirementCheckBinding, type RequirementCheckBinding } from './requirement-check-inputs'
import {
  enrolledSourceChanged,
  requirementExcerpt,
  summarizeRequirementProposal
} from './requirement-proposal'

/** Keeps a host-made coverage verdict apart from one a plan reviewer wrote. */
export const REQUIREMENT_COVERAGE_DISPATCH_PREFIX = 'requirement-coverage:'

export type IngestedRequirementCoverage = {
  mappings: readonly RequirementMapping[]
  /** Present when an enforced plan leaves a required ID without a task. */
  rejection?: { round: 1 | 2; report: PlanReviewReport }
}

type PlanReviewTarget = Extract<ObjectiveAction, { kind: 'dispatch-plan-review' }>['target']
type PlanTarget = {
  target: RequirementMappingTarget
  number: number
  mappings: readonly RequirementMapping[]
  coverage: RequirementCoverage
}

/** What a plan reviewer checks a proposed plan against. */
export type RequirementPlanCoverage = {
  approvedRevision: number
  requirements: readonly Pick<
    ObjectiveRequirement,
    'id' | 'kind' | 'required' | 'text' | 'verification'
  >[]
  mappings: readonly { taskKey: string; criterionIndex: number | null; requirementIds: string[] }[]
  uncoveredIds: readonly string[]
  outdatedIds: readonly string[]
}

/** Versioned approved scope, its open proposal, and which plan task serves which requirement. */
export class ObjectiveStoreRequirements {
  constructor(
    private readonly database: ObjectiveDatabase,
    private readonly queries: ObjectiveStoreQueries,
    private readonly now: () => number,
    private readonly verification: ObjectiveStoreRequirementVerification,
    private readonly repairs: ObjectiveStoreRequirementRepairs
  ) {}

  unsupportedReason(
    contract: Pick<ObjectiveEnrollmentPayload, 'requirements'>
  ): 'contract-version' | 'read-only-storage' | null {
    return requirementsUnsupportedReason(this.database, contract)
  }

  request(
    watcherId: string,
    contract: ObjectiveEnrollmentPayload,
    request: RequirementRequest
  ): RequirementRequestResult {
    return requestRequirementChange(this.database, this.now, watcherId, contract, request)
  }

  approve(args: ApproveRequirementsArgs): ApproveRequirementsResult {
    return approveRequirementProposal(this.database, args)
  }

  approved(watcherId: string, revision?: number): RequirementRevision | null {
    return readApprovedRequirements(this.database.connection(), watcherId, revision)
  }

  hasApproved(watcherId: string, digest: string): boolean {
    return (
      oneRow(
        this.database
          .connection()
          .prepare(
            'SELECT revision FROM requirement_revision WHERE watcher_id = ? AND proposal_digest = ?'
          ),
        watcherId,
        digest
      ) !== undefined
    )
  }

  recordIngested(
    db: Database.Database,
    args: {
      watcherId: string
      target: RequirementMappingTarget
      coverage: IngestedRequirementCoverage
      createdAtMs: number
    }
  ): void {
    const { watcherId, target, coverage, createdAtMs } = args
    saveRequirementMappings(db, watcherId, target, coverage.mappings)
    if (coverage.rejection) {
      const { round, report } = coverage.rejection
      recordPlanReviewAndRejectRoundOneTargetInTransaction(db, {
        watcherId,
        targetKind: target.kind,
        targetId: target.id,
        round,
        dispatchId: `${REQUIREMENT_COVERAGE_DISPATCH_PREFIX}${target.kind}:${target.id}:${round}`,
        report,
        reportDigest: objectiveResultDigest(report),
        createdAtMs
      })
    }
  }

  /** The mapping a repair would leave behind, computed the way applying it will. */
  patchedMappings(
    revisionId: string,
    nextPlan: readonly ObjectivePlanTask[],
    declared: readonly RequirementMapping[]
  ): RequirementMapping[] {
    return carryRequirementMappings({
      previousPlan: this.queries.getPlan(revisionId) ?? [],
      nextPlan,
      previous:
        readRequirementMappings(this.database.connection(), { kind: 'revision', id: revisionId }) ??
        [],
      declared
    })
  }

  private planTargets(watcherId: string, approved: RequirementRevision): PlanTarget[] {
    const db = this.database.connection()
    const revisions = allRows<{ id: string; revision_number: number; status: string }>(
      db.prepare(`SELECT id, revision_number, status FROM plan_revision
        WHERE watcher_id = ? AND status IN ('approved', 'draft') ORDER BY status, revision_number DESC`),
      watcherId
    ).map(({ id, revision_number }) => ({
      target: { kind: 'revision' as const, id },
      number: revision_number,
      mappings: readRequirementMappings(db, { kind: 'revision', id }) ?? []
    }))
    const patches = listPlanPatches(this.database, watcherId)
      .filter((patch) => patch.status === 'pending')
      .flatMap((patch) => {
        const applied = applyRevisionAmendmentPatch(this.queries.getPlan(patch.revisionId) ?? [], {
          digest: patch.digest,
          attestation: 'requirement-coverage',
          ...patch.report.repair
        })
        const declared = readRequirementMappings(db, { kind: 'patch', id: patch.id }) ?? []
        return applied.ok
          ? [
              {
                target: { kind: 'patch' as const, id: patch.id },
                number: patch.repairOrdinal,
                mappings: this.patchedMappings(patch.revisionId, applied.plan, declared)
              }
            ]
          : []
      })
    return [...revisions, ...patches].map(({ target, number, mappings }) => ({
      target,
      number,
      mappings,
      coverage: evaluateRequirementCoverage(approved.requirements, mappings)
    }))
  }

  planCoverage(watcherId: string, target: PlanReviewTarget): RequirementPlanCoverage | null {
    const approved = this.approved(watcherId)
    const id = target.kind === 'revision' ? target.revisionId : target.patchId
    const plan = approved
      ? this.planTargets(watcherId, approved).find(
          (candidate) => candidate.target.kind === target.kind && candidate.target.id === id
        )
      : undefined
    return approved && plan
      ? {
          approvedRevision: approved.revision,
          requirements: approved.requirements.map(
            ({ id: requirementId, kind, required, text, verification }) => ({
              id: requirementId,
              kind,
              required,
              text,
              verification
            })
          ),
          mappings: plan.mappings.map(({ taskKey, criterionIndex, requirements }) => ({
            taskKey,
            criterionIndex,
            requirementIds: requirements.map((requirement) => requirement.id)
          })),
          uncoveredIds: plan.coverage.uncoveredIds,
          outdatedIds: plan.coverage.outdatedIds
        }
      : null
  }

  /** Undefined for an objective that did not opt in, so its world is what it always was. */
  state(
    watcherId: string,
    contract: ObjectiveEnrollmentPayload
  ): ObjectiveRequirementState | undefined {
    if (!contract.requirements) {
      return undefined
    }
    const { mode } = contract.requirements
    if (this.unsupportedReason(contract)) {
      return { mode, status: 'unsupported', approvedRevision: null, pending: null, targets: [] }
    }
    const approved = this.approved(watcherId)
    const open = openRequirementProposal(this.database.connection(), watcherId, contract)
    return {
      mode,
      status: approved ? 'approved' : 'awaiting-approval',
      approvedRevision: approved?.revision ?? null,
      pending: open
        ? {
            proposalId: open.proposal.id,
            baseRevision: open.proposal.baseRevision,
            digest: open.digest,
            summary: summarizeRequirementProposal(open.proposal, approved?.requirements ?? []),
            reducedIds: reducedRequirementIds(open.proposal.changes)
          }
        : null,
      targets: approved
        ? this.planTargets(watcherId, approved).map(({ target, coverage }) => ({
            ...target,
            complete: coverage.complete,
            uncoveredIds: coverage.uncoveredIds,
            outdatedIds: coverage.outdatedIds
          }))
        : []
    }
  }

  /** Required IDs the plan revision still owes, for the check that guards a landing. */
  owedIds(watcherId: string, revisionId: string): string[] {
    const approved = this.approved(watcherId)
    return approved
      ? evaluateRequirementCoverage(approved.requirements, this.mappings(revisionId)).uncoveredIds
      : []
  }

  mappings(planRevisionId: string): RequirementMapping[] {
    return (
      readRequirementMappings(this.database.connection(), {
        kind: 'revision',
        id: planRevisionId
      }) ?? []
    )
  }

  /** What an independent check of each approved requirement is bound to under this plan. */
  checkBindings(
    approved: RequirementRevision,
    planRevisionId: string | null
  ): Map<string, RequirementCheckBinding> {
    const plan = (planRevisionId !== null && this.queries.getPlan(planRevisionId)) || []
    const mappings = planRevisionId === null ? [] : this.mappings(planRevisionId)
    const repairs = this.repairs.histories(approved.objectiveId)
    return new Map(
      approved.requirements.map((requirement) => [
        requirement.id,
        requirementCheckBinding(
          requirement,
          plan,
          mappings,
          repairs.get(requirementRepairKey(requirement))?.appliedCount
        )
      ])
    )
  }

  detail(
    watcherId: string,
    contract: ObjectiveEnrollmentPayload
  ): ObjectiveDetailRequirements | undefined {
    if (!contract.requirements) {
      return undefined
    }
    const { version, mode } = contract.requirements
    const unsupportedReason = this.unsupportedReason(contract)
    if (unsupportedReason) {
      return {
        version,
        mode,
        status: 'unsupported',
        unsupportedReason,
        approvedRevision: null,
        planRevision: null,
        sourceDigest: null,
        sourceChanged: false,
        complete: false,
        uncoveredIds: [],
        outdatedIds: [],
        requirements: [],
        pending: null
      }
    }
    const approved = this.approved(watcherId)
    const open = openRequirementProposal(this.database.connection(), watcherId, contract)
    const plan = approved
      ? this.planTargets(watcherId, approved).find(({ target }) => target.kind === 'revision')
      : undefined
    const coverage = evaluateRequirementCoverage(approved?.requirements ?? [], [])
    const current = plan?.coverage ?? coverage
    const verification = this.verification.state(watcherId)
    return {
      version,
      mode,
      status: approved ? 'approved' : 'awaiting-approval',
      approvedRevision: approved?.revision ?? null,
      planRevision: plan?.number ?? null,
      sourceDigest: approved?.sourceDigest ?? null,
      sourceChanged: approved !== null && enrolledSourceChanged(contract, approved),
      complete: approved !== null && plan !== undefined && current.complete,
      uncoveredIds: current.uncoveredIds,
      outdatedIds: current.outdatedIds,
      requirements: (approved?.requirements ?? []).map((requirement) => {
        const planned = current.requirements.get(requirement.id)
        return {
          id: requirement.id,
          kind: requirement.kind,
          required: requirement.required,
          digest: requirement.digest,
          excerpt: requirementExcerpt(requirement.text),
          verification:
            requirement.verification === null ? null : requirementExcerpt(requirement.verification),
          source: requirement.source,
          coverage: planned?.state ?? 'uncovered',
          taskKeys: planned?.taskKeys ?? []
        }
      }),
      pending: open
        ? {
            proposalId: open.proposal.id,
            baseRevision: open.proposal.baseRevision,
            reason: open.proposal.reason,
            summary: summarizeRequirementProposal(open.proposal, approved?.requirements ?? []),
            changes: open.proposal.changes,
            reducedIds: reducedRequirementIds(open.proposal.changes),
            uncaptured: open.proposal.uncaptured
          }
        : null,
      ...(verification ? { verification } : {})
    }
  }

  /** Null until something is approved: a proposal is not a scope other services may rely on. */
  references(
    watcherId: string,
    grant: RequirementReferenceGrant,
    filter: RequirementReferenceFilter = {}
  ): RequirementReferences | null {
    const latest = this.approved(watcherId)
    const selected =
      filter.revision === undefined ? latest : this.approved(watcherId, filter.revision)
    return latest && selected
      ? projectRequirementReferences(selected, latest.revision, grant, filter)
      : null
  }
}
