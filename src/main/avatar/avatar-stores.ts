import { AvatarCheckStore } from './avatar-check-store'
import type { AvatarDatabase } from './avatar-database'
import { AvatarDeliveryStore } from './avatar-delivery-store'
import { AvatarDirectiveStore } from './avatar-directive-store'
import { AvatarInboxStore } from './avatar-inbox-store'
import { AvatarLogStore } from './avatar-log-store'
import { AvatarRuleStore } from './avatar-rule-store'
import { AvatarTargetStore } from './avatar-target-store'

/** Every table of `avatar.db`, over one database so cross-table writes share a transaction. */
export type AvatarStores = {
  database: AvatarDatabase
  log: AvatarLogStore
  rules: AvatarRuleStore
  directives: AvatarDirectiveStore
  inbox: AvatarInboxStore
  checks: AvatarCheckStore
  deliveries: AvatarDeliveryStore
  targets: AvatarTargetStore
}

export function createAvatarStores(
  database: AvatarDatabase,
  now: () => number = Date.now
): AvatarStores {
  return {
    database,
    log: new AvatarLogStore(database, now),
    rules: new AvatarRuleStore(database, now),
    directives: new AvatarDirectiveStore(database, now),
    inbox: new AvatarInboxStore(database, now),
    checks: new AvatarCheckStore(database, now),
    deliveries: new AvatarDeliveryStore(database, now),
    targets: new AvatarTargetStore(database, now)
  }
}

/** Applies every retention rule, in an order where the log prune still sees the items and rules it keeps for. */
export function pruneAvatarStores(stores: AvatarStores): void {
  stores.database.write(() => {
    stores.log.prune()
    stores.inbox.prune()
    stores.checks.prune()
    stores.directives.prune()
    stores.deliveries.prune()
    stores.targets.prune()
  })
}
