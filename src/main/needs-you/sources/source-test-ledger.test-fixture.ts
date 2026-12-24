import { AvatarDatabase } from '../../avatar/avatar-database'
import { AvatarHold } from '../../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../../avatar/avatar-hold-persistence'
import { createAvatarStores, type AvatarStores } from '../../avatar/avatar-stores'
import { NeedsYouLedger } from '../needs-you-ledger'

/** A real ledger over an in-memory inbox, which a source records into and a test reads back. */
export function sourceTestLedger(now: () => number = Date.now): {
  ledger: NeedsYouLedger
  hold: AvatarHold
  stores: AvatarStores
  dispose: () => void
} {
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  const persistence = createInboxStoreHoldPersistence(stores.inbox)
  const hold = new AvatarHold({
    hostId: 'local',
    persistence,
    deliver: async () => true,
    hasReceipt: () => false,
    warn: () => {}
  })
  hold.start()
  const ledger = new NeedsYouLedger({ hold, persistence, hostId: 'local', now })
  return {
    ledger,
    hold,
    stores,
    dispose: () => {
      ledger.dispose()
      hold.dispose()
    }
  }
}
