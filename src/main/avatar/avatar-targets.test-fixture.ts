import { AvatarDatabase } from './avatar-database'
import { createAvatarStores } from './avatar-stores'
import { AvatarUserActions, bindAvatarUserActions } from './avatar-user-actions'

export function trackAvatarTargets(runtime: object) {
  const database = new AvatarDatabase(':memory:')
  const stores = createAvatarStores(database)
  const actions = new AvatarUserActions({
    stores,
    rpc: {
      call: async () => {
        throw new Error('An owner completion does not call RPC')
      }
    },
    currentTurnId: () => null,
    steer: async () => false,
    queue: () => undefined
  })
  bindAvatarUserActions(runtime, actions)
  return {
    stores,
    close: () => {
      bindAvatarUserActions(runtime, null)
      actions.dispose()
      database.close()
    }
  }
}
