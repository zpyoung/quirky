import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-environment'
import { createTrajectoryStoreOwner, type TrajectoryStoreOwner } from './trajectory-store-owner'

let owner: TrajectoryStoreOwner | null = null

/**
 * This runtime's store. Only the `trajectoryStore.*` methods may ask for it: nothing in a chat may
 * write here before captured traces have consent and redaction.
 */
export function trajectoryStoreOwner(): TrajectoryStoreOwner {
  if (!owner) {
    const environment = getAppEnvironment()
    const created = createTrajectoryStoreOwner(
      join(environment.getPath('userData'), 'trajectory-store')
    )
    environment.onWillQuit(() => void created.close())
    owner = created
  }
  return owner
}
