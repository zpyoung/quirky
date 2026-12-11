import * as electron from 'electron'
import { z } from 'zod'
import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import { INBOX_ITEM_STATE_VALUES } from '../../shared/avatar/avatar-types'
import { createFleetEnvironmentTransport } from '../fork-heimdall/fleet-environment-transport'
import { getWorkstreamDecisions } from '../fork-workstreams/workstream-decisions'
import type { OpenAsk } from '../fork-workstreams/workstream-decision-request-ids'
import { setPairedWorkstreamAvatarRuleSource } from '../fork-workstreams/workstream-avatar-rules'
import { deliverNativeNotification } from '../ipc/native-notification-delivery'
import { getActiveNotificationDeliveryService } from '../notifications/notification-delivery-service'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { bindAvatarInbox, readPairedAvatarLiaisonRules } from '../runtime/rpc/methods/avatar-inbox'
import { bindNeedsYouFeed } from '../runtime/rpc/methods/needs-you'
import { NeedsYouFeed } from '../needs-you/needs-you-feed'
import { NeedsYouLedger, setNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { avatarHoldFor } from './avatar-authority'
import {
  createAvatarDirectDelivery,
  deliverNativeAvatarNotice,
  type AvatarDirectDeliveryChannels
} from './avatar-direct-delivery'
import { AvatarHold, setAvatarHold, type AvatarHoldRemotePort } from './avatar-hold'
import { AvatarHoldFeed } from './avatar-hold-feed'
import {
  AvatarHeldItemsFile,
  createDeliveryStoreReceipts,
  createInboxStoreHoldPersistence
} from './avatar-hold-persistence'
import type { AvatarPresencePort } from './avatar-runtime-ports'
import { createAvatarRpcPort } from './avatar-rpc-dispatch'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import type { AvatarStores } from './avatar-stores'

const releaseResultSchema = z.looseObject({
  items: z.array(
    z.looseObject({
      itemId: z.string(),
      state: z.enum(INBOX_ITEM_STATE_VALUES).nullable().catch(null)
    })
  )
})

function nativeNotificationsSupported(): boolean {
  return (
    'Notification' in electron &&
    typeof electron.Notification?.isSupported === 'function' &&
    electron.Notification.isSupported()
  )
}

function deliveryChannels(store: Store, isServeMode: boolean): AvatarDirectDeliveryChannels {
  return {
    dispatch: (request) => {
      const service = getActiveNotificationDeliveryService()
      if (service) {
        return service.dispatch(request)
      }
      // a headless host never builds the service, so its sources notify nothing today either
      return isServeMode ? { delivered: false } : null
    },
    native: (notice) =>
      nativeNotificationsSupported()
        ? deliverNativeAvatarNotice(
            store.getSettings().notifications,
            notice,
            deliverNativeNotification
          )
        : false,
    sendDecisionNow: async (workstreamId, decisionId, note) => {
      let decisions: ReturnType<typeof getWorkstreamDecisions>
      try {
        decisions = getWorkstreamDecisions()
      } catch {
        return false
      }
      try {
        return await decisions.asks.sendNow(workstreamId, decisionId, note)
      } catch (error) {
        console.warn('[avatar] a held decision could not be sent', workstreamId, error)
        return false
      }
    }
  }
}

function decisionHoldKeysForAsk(askId: string): string[] {
  let owner: OpenAsk | null
  try {
    owner = getWorkstreamDecisions().asks.ownerOf(askId)
  } catch {
    return []
  }
  return owner ? [holdKeyOf({ kind: 'workstream-decision', ...owner })] : []
}

function remoteRelease(runtime: QuirkyRuntimeService, userDataPath: string): AvatarHoldRemotePort {
  const rpc = createAvatarRpcPort({ runtime, userDataPath, sessionId: () => null })
  return {
    release: async (hostId, itemIds, outcome) => {
      const result = releaseResultSchema.safeParse(
        await rpc.call(hostId, 'avatarInbox.release', { itemIds, outcome })
      )
      return result.success ? result.data.items : []
    }
  }
}

/**
 * Builds this host's hold, inert until a presence lease arrives, and serves `avatarInbox.*` from
 * it, and the Needs you ledger over the same store, which exists whether or not the avatar is on.
 * The desktop keeps items in `avatar.db`, where its inbox reads them, and attaches the hold to
 * the avatar's settlement; a headless host keeps them in `held-items.json`.
 */
export function startAvatarHold(
  runtime: QuirkyRuntimeService,
  store: Store,
  options: { stores: AvatarStores; userDataPath: string; isServeMode: boolean }
): AvatarHold {
  const { stores, userDataPath, isServeMode } = options
  const file = isServeMode
    ? new AvatarHeldItemsFile(() => store.getProfileStorageDirectory())
    : null
  const receipts = file ?? createDeliveryStoreReceipts(stores.deliveries)
  const delivery = createAvatarDirectDelivery({
    channels: deliveryChannels(store, isServeMode),
    receipts,
    ...(file === null
      ? {
          onDelivered: (item, reason) =>
            stores.log.append({
              kind: 'delivered-direct',
              target: null,
              body: { itemId: item.id, itemKind: item.kind, reason }
            })
        }
      : {})
  })
  const persistence = file ?? createInboxStoreHoldPersistence(stores.inbox)
  const hold = new AvatarHold({
    hostId: AVATAR_LOCAL_HOST_ID,
    persistence,
    deliver: (item, reason) => delivery.deliverHeldItemDirect(item, reason),
    hasReceipt: (itemId) => receipts.has(itemId),
    decisionHoldKeysForAsk,
    ...(isServeMode
      ? {}
      : {
          remote: remoteRelease(runtime, userDataPath),
          pairedEnvironments: createFleetEnvironmentTransport(() => userDataPath)
        })
  })
  const feed = new AvatarHoldFeed(hold)
  bindAvatarInbox(runtime, { hold, feed })
  if (isServeMode) {
    setPairedWorkstreamAvatarRuleSource((id, precedentId) =>
      readPairedAvatarLiaisonRules(runtime, id, precedentId)
    )
  }
  setAvatarHold(hold)
  const ledger = new NeedsYouLedger({ hold, persistence, hostId: AVATAR_LOCAL_HOST_ID })
  const needsYouFeed = new NeedsYouFeed(ledger)
  bindNeedsYouFeed(runtime, needsYouFeed)
  setNeedsYouLedger(ledger)
  if (!isServeMode) {
    avatarHoldFor(runtime).attach(hold)
  }
  hold.start()
  electron.app?.once?.('will-quit', () => {
    if (isServeMode) {
      setPairedWorkstreamAvatarRuleSource(null)
    }
    setNeedsYouLedger(null)
    setAvatarHold(null)
    needsYouFeed.dispose()
    ledger.dispose()
    feed.dispose()
    hold.dispose()
  })
  return hold
}

/**
 * The avatar's presence port on the desktop. Going down ends the lease here and on every paired
 * host at once (a zero TTL), so their held items reach you without waiting for the lease to lapse.
 */
export function createAvatarPresenceRelease(
  runtime: QuirkyRuntimeService,
  userDataPath: string,
  hold: () => AvatarHold | null
): AvatarPresencePort {
  const rpc = createAvatarRpcPort({ runtime, userDataPath, sessionId: () => null })
  return {
    setPresent: (present) => {
      if (present) {
        return
      }
      hold()?.setPresence(null)
      const avatarHostId = runtime.getRuntimeId()
      for (const hostId of rpc.pairedHostIds()) {
        void rpc
          .call(hostId, 'avatarInbox.presence', { avatarHostId, ttlMs: 0 })
          .catch(() => undefined)
      }
    }
  }
}
