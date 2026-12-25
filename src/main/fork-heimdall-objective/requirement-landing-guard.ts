import {
  requirementProofHolds,
  unprovenRequirementIds
} from '../../shared/fork-heimdall-objective/requirement-verification'
import type { ObjectiveSnapshotBinding } from './execution-context'
import type { ObjectiveStore } from './objective-store'
import { assessRequirementVerification } from './requirement-verification-assessment'

/** Looks at the workspace again right before a delivery step, because the snapshot may be older. */
export async function requirementLandingHold(
  objectiveStore: ObjectiveStore,
  { enrollment, contract, target }: ObjectiveSnapshotBinding,
  revisionId: string
): Promise<string | null> {
  if (contract.requirements?.mode !== 'enforced') {
    return null
  }
  const state = objectiveStore.requirements.state(enrollment.watcherId, contract)
  const verification = await assessRequirementVerification({
    objectiveStore,
    enrollment,
    contract,
    target,
    planRevisionId: revisionId,
    atMs: Date.now()
  })
  return requirementProofHolds(state && verification ? { ...state, verification } : state)
    ? null
    : `requirements-unverified:${verification ? unprovenRequirementIds(verification).join(',') : 'unavailable'}`
}
