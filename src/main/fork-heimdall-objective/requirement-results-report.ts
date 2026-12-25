import type { LeaseGuard } from '../../shared/fork-heimdall/kind-contract'
import type { ObjectiveWorld } from '../../shared/fork-heimdall-objective/detail-types'
import type { DispatchReviewerAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { RequirementRevision } from '../../shared/fork-heimdall-objective/requirement-contract'
import {
  RequirementResultsError,
  readRequirementResults
} from '../../shared/fork-heimdall-objective/requirement-verification'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import type { ObjectiveSnapshotBinding } from './execution-context'
import type { ObjectiveStore } from './objective-store'
import type { RequirementVerificationRun } from './objective-store-requirement-verification'
import {
  observeRequirementTree,
  requirementCheckContext,
  requirementInputDigest
} from './requirement-check-inputs'
import { trackedRequirements } from './requirement-mapping-report'
import type { RequirementReviewContext } from './requirement-review-prompt'

/** The v1 review stays strict, so the requirement verdicts are read beside it. */
export function separateRequirementResults(input: unknown): { review: unknown; results: unknown } {
  if (input === null || typeof input !== 'object' || !('requirementResults' in input)) {
    return { review: input, results: undefined }
  }
  const { requirementResults: results, ...review } = input
  return { review, results }
}

/**
 * Records what this review is asked, then returns it for the prompt. Null when nothing is tracked or
 * every requirement already has a current answer, which leaves the review as it always was.
 */
export async function prepareRequirementReview(args: {
  action: DispatchReviewerAction
  attemptFingerprint: string
  binding: ObjectiveSnapshotBinding
  world: ObjectiveWorld
  objectiveStore: ObjectiveStore
}): Promise<RequirementReviewContext | null> {
  const { action, binding, objectiveStore } = args
  const { enrollment, contract, target } = binding
  const approved =
    action.judgmentReviewOf === undefined
      ? trackedRequirements(objectiveStore, enrollment.watcherId, contract)
      : null
  const answered = new Set(
    (args.world.requirements?.verification?.requirements ?? [])
      .filter(({ verdict }) => verdict !== 'unverified')
      .map(({ id, digest }) => `${id}:${digest}`)
  )
  const asked = (approved?.requirements ?? []).filter(
    ({ id, digest }) => !answered.has(`${id}:${digest}`)
  )
  if (!approved || asked.length === 0) {
    return null
  }
  const bindings = objectiveStore.requirements.checkBindings(approved, action.revisionId)
  objectiveStore.requirementVerification.request({
    attemptFingerprint: args.attemptFingerprint,
    watcherId: enrollment.watcherId,
    request: {
      version: 1,
      approvedRevision: approved.revision,
      planRevisionId: action.revisionId,
      treeDigest: requirementInputDigest(await observeRequirementTree(target), ['**']),
      ...requirementCheckContext(enrollment, contract),
      requirements: asked.map(({ id }) => ({ id, ...bindings.get(id)! }))
    },
    requestedAtMs: Date.now()
  })
  return reviewContext(approved, asked, objectiveStore, action.revisionId)
}

function reviewContext(
  approved: RequirementRevision,
  asked: RequirementRevision['requirements'],
  objectiveStore: ObjectiveStore,
  planRevisionId: string
): RequirementReviewContext {
  const mappings = objectiveStore.requirements.mappings(planRevisionId)
  return {
    objectiveId: approved.objectiveId,
    approvedRevision: approved.revision,
    requirements: asked.map(({ id, kind, text, verification }) => ({
      id,
      kind,
      text,
      verification,
      planned: mappings
        .filter(({ requirements }) => requirements.some((requirement) => requirement.id === id))
        .map(({ taskKey, criterionIndex }) => ({ taskKey, criterionIndex }))
    }))
  }
}

function requestedResults(run: RequirementVerificationRun, results: unknown) {
  return readRequirementResults(results, {
    approvedRevision: run.request.approvedRevision,
    ids: run.request.requirements.map(({ id }) => id)
  })
}

/** Throws with a message the reviewer can act on while its session is still open. */
export function assertRequirementResults(
  objectiveStore: ObjectiveStore,
  attemptFingerprint: string,
  results: unknown
): void {
  const run = objectiveStore.requirementVerification.run(attemptFingerprint)
  if (run) {
    requestedResults(run, results)
  } else if (results !== undefined) {
    throw new RequirementResultsError('requirementResults: this review was not asked for any.')
  }
}

/** Stores the answer against the workspace as it is now. A later change makes it history, not proof. */
export async function recordRequirementResults(args: {
  objectiveStore: ObjectiveStore
  lease: LeaseGuard
  attemptFingerprint: string
  dispatchId: string
  target: ObjectiveWorkspaceTarget
  results: unknown
  observedAtMs: number
}): Promise<void> {
  const { requirementVerification } = args.objectiveStore
  const run = requirementVerification.run(args.attemptFingerprint)
  if (run?.status !== 'requested') {
    return
  }
  let results: ReturnType<typeof requestedResults> | RequirementResultsError
  try {
    results = requestedResults(run, args.results)
  } catch (error) {
    if (!(error instanceof RequirementResultsError)) {
      throw error
    }
    results = error
  }
  const tree = await observeRequirementTree(args.target)
  await args.lease.assertHeld()
  requirementVerification.record({
    run,
    dispatchId: args.dispatchId,
    results,
    tree,
    observedAtMs: args.observedAtMs,
    completedAtMs: Date.now()
  })
}
