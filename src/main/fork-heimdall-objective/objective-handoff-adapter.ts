import { deriveBudgetState } from '../../shared/fork-heimdall/budget'
import { judgmentHandoffHold } from '../../shared/fork-heimdall/judgment/objective-judgment-policy'
import type { HandoffAdapter } from '../../shared/fork-heimdall/kind-contract'
import type { ObjectiveWorld } from '../../shared/fork-heimdall-objective/detail-types'
import { stopRungForBar } from '../../shared/fork-heimdall-objective/landing-ladder'
import { deriveHandoffInput } from '../../shared/fork-heimdall-objective/objective-handoff-policy'
import { objectiveContractFromEnrollment } from './definition'
import type { ObjectiveStore } from './objective-store'
import { HostedReviewLandingPayloadSchema } from './objective-store-data'

/** Hands a hosted review that reached its landing bar to the next watcher. */
export function objectiveHandoffAdapter(
  objectiveStore: ObjectiveStore,
  latestWorlds: Map<string, ObjectiveWorld>
): HandoffAdapter<ObjectiveWorld> {
  return {
    derive(enrollment, fired, ledger) {
      const contract = objectiveContractFromEnrollment(enrollment)
      if (stopRungForBar(contract.landingBar) !== 'hosted-review') {
        return { kind: 'none', reason: 'bar-below-hosted-review' }
      }
      if (!fired.detail) {
        return { kind: 'none', reason: 'hosted-review-row-missing' }
      }
      const landing = HostedReviewLandingPayloadSchema.safeParse(
        objectiveStore.landingRow(enrollment.watcherId, 'hosted-review', fired.detail)
      )
      if (!landing.success) {
        return { kind: 'none', reason: 'hosted-review-row-missing' }
      }
      const judgmentHold = latestWorlds.get(enrollment.watcherId)
      if (judgmentHold) {
        const reason = judgmentHandoffHold(judgmentHold)
        if (reason) {
          return { kind: 'none', reason }
        }
      }
      return {
        kind: 'enroll',
        input: deriveHandoffInput({
          enrollment,
          contract,
          landing: landing.data,
          budgetState: deriveBudgetState(ledger, enrollment.budget)
        }),
        reason: 'bar-reached'
      }
    }
  }
}
