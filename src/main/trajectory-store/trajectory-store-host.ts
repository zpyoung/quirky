import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-environment'
import { createTrajectoryStoreOwner, type TrajectoryStoreOwner } from './trajectory-store-owner'
import { closeTrajectoryStoreOnShutdown } from './trajectory-store-shutdown'

let owner: TrajectoryStoreOwner | null = null

/**
 * This runtime's store. Only the `trajectoryStore.*` methods and Observe may ask for it. A chat's
 * events get here through Observe alone, which has their consent, redaction and deletion.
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
