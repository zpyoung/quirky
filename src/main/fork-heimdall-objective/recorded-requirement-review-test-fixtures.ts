import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import { activeObjectiveRevision } from '../../shared/fork-heimdall-objective/decision-context'
import type { RequirementResult } from '../../shared/fork-heimdall-objective/requirement-verification'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import type { ObjectiveStore } from './objective-store'
import {
  observeRequirementTree,
  requirementCheckContext,
  requirementInputDigest
} from './requirement-check-inputs'
import { recordRequirementResults } from './requirement-results-report'

const HELD_LEASE = {
  epoch: 1,
  holder: 'recorded-review',
  assertHeld: async () => {},
  renewLoop: () => ({ dispose: () => {} })
}

/**
 * Asks and records one independent review through the functions a dispatched reviewer goes through,
 * without the agent. The objective needs an approved scope and an active plan.
 */
export async function recordRequirementReview(args: {
  objectiveStore: ObjectiveStore
  enrollment: WatcherEnrollment
  contract: ObjectiveEnrollmentPayload
  target: ObjectiveWorkspaceTarget
  /** Names the review, so its evidence IDs are the same every time. */
  attemptFingerprint: string
  observedAtMs: number
  /** Only these requirements are asked about. */
  results: readonly RequirementResult[]
  /** Runs between the question and the answer, when a late review loses its files. */
  whileReviewing?: () => Promise<void>
}): Promise<void> {
  const { objectiveStore, enrollment, contract, target, attemptFingerprint, observedAtMs } = args
  const { watcherId } = enrollment
  const approved = objectiveStore.requirements.approved(watcherId)
  const plan = activeObjectiveRevision({ plan: objectiveStore.project(watcherId) })
  if (!approved || !plan) {
    throw new Error('Only an approved scope with an active plan can be reviewed')
  }
  const bindings = objectiveStore.requirements.checkBindings(approved, plan.id)
  objectiveStore.requirementVerification.request({
    attemptFingerprint,
    watcherId,
    request: {
      version: 1,
      approvedRevision: approved.revision,
      planRevisionId: plan.id,
      treeDigest: requirementInputDigest(await observeRequirementTree(target), ['**']),
      ...requirementCheckContext(enrollment, contract),
      requirements: args.results.map(({ id }) => ({ id, ...bindings.get(id)! }))
    },
    requestedAtMs: observedAtMs
  })
  await args.whileReviewing?.()
  await recordRequirementResults({
    objectiveStore,
    lease: HELD_LEASE,
    attemptFingerprint,
    dispatchId: `dispatch-${attemptFingerprint}`,
    target,
    results: { version: 1, approvedRevision: approved.revision, results: args.results },
    observedAtMs
  })
}
