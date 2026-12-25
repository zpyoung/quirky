import type { Snapshot } from '../../shared/fork-heimdall/snapshot'
import type { ObjectiveWorld } from '../../shared/fork-heimdall-objective/detail-types'
import {
  highestReachedRung,
  reachedRungs,
  stopRungForBar
} from '../../shared/fork-heimdall-objective/landing-ladder'

export function objectivePhase(snapshot: Snapshot<ObjectiveWorld>): string {
  const reached = reachedRungs(snapshot.world.plan.landing, snapshot.contentIdentity)
  const currentLanding = highestReachedRung(snapshot.world.plan.landing, snapshot.contentIdentity)
  if (reached.has(stopRungForBar(snapshot.world.contract.landingBar))) {
    return 'landed'
  }
  if (currentLanding !== null) {
    return 'landing'
  }
  const revision = snapshot.world.plan.revisions.find((entry) => entry.status === 'approved')
  if (!revision) {
    return 'planning'
  }
  const nodes = snapshot.world.plan.nodes.filter((node) => node.revisionId === revision.id)
  if (nodes.some((node) => node.state !== 'succeeded' && node.state !== 'replanned')) {
    return 'implementation'
  }
  const checksCurrent = nodes
    .flatMap((node) => node.criteria)
    .filter((criterion) => criterion.shellCheckable)
    .every((criterion) => criterion.lastCheck?.contentIdentity === snapshot.contentIdentity)
  return checksCurrent ? 'review' : 'checks'
}
