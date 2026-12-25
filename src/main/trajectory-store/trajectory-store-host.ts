import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-environment'
import { createTrajectoryStoreOwner, type TrajectoryStoreOwner } from './trajectory-store-owner'
import { closeTrajectoryStoreOnShutdown } from './trajectory-store-shutdown'

let owner: TrajectoryStoreOwner | null = null

/**
 * This runtime's store. Only the `trajectoryStore.*` methods may ask for it: nothing in a chat may
 * write here before captured traces have consent and redaction.
 */
export function trajectoryStoreOwner(): TrajectoryStoreOwner {
  if (!owner) {
    owner = createTrajectoryStoreOwner(
      join(getAppEnvironment().getPath('userData'), 'trajectory-store')
    )
    closeTrajectoryStoreOnShutdown(owner.close)
  }
  return owner
}
