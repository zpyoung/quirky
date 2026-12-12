import { AVATAR_INBOX_DIRECT_ITEMS_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import { AVATAR_PRESENCE_TTL_MS, isAvatarItemKind } from '../../../../shared/avatar/avatar-types'
import {
  AvatarInboxPresenceParams,
  AvatarInboxReleaseParams,
  AvatarInboxSubscribeParams,
  type AvatarInboxPresenceResult,
  type AvatarInboxReleaseResult
} from '../../../../shared/rpc-contract/avatar-params'
import type { RuntimeConstructionServices } from '../../construction/runtime-construction-services'
import type { AvatarHold } from '../../../avatar/avatar-hold'
import type { AvatarHoldFeed } from '../../../avatar/avatar-hold-feed'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { hasRuntimePairedProvenance } from '../user-transport-provenance'

type AvatarInboxBinding = { hold: AvatarHold; feed: AvatarHoldFeed }

const avatarInboxes = new WeakMap<RuntimeConstructionServices, AvatarInboxBinding>()

export function bindAvatarInbox(
  runtime: RuntimeConstructionServices,
  binding: AvatarInboxBinding
): void {
  avatarInboxes.set(runtime, binding)
}

function requireAvatarInbox(runtime: RuntimeConstructionServices): AvatarInboxBinding {
  const binding = avatarInboxes.get(runtime)
  if (!binding) {
    throw new PublicRpcError(
      'unavailable',
      'runtime_unavailable',
      [],
      undefined,
      'The avatar hold is unavailable on this runtime.'
    )
  }
  return binding
}

/**
 * Only the avatar host, connected as a paired desktop, may set presence or read and release items.
 * Returns the caller's paired device subject, which the transport proved from its device token.
 */
function assertRuntimePaired(context: Pick<RpcContext, 'caller' | 'clientKind'>): string {
  const { caller } = context
  if (!hasRuntimePairedProvenance(caller, context.clientKind) || caller?.kind !== 'paired-device') {
    throw new PublicRpcError(
      'unauthorized',
      'caller_not_allowed',
      [],
      undefined,
      'Only a paired desktop can reach the avatar hold.'
    )
  }
  return caller.deviceId
}

/**
 * Binds a lease to the paired device that took it, never to the `avatarHostId` the caller names.
 * With no live lease, any paired desktop may take one; releasing needs a live lease of your own.
 */
function assertLeaseHolder(
  hold: AvatarHold,
  deviceId: string,
  action: 'presence' | 'release'
): void {
  const lease = hold.liveLease()
  if (lease === null ? action === 'presence' : lease.holderDeviceId === deviceId) {
    return
  }
  throw new PublicRpcError(
    'unauthorized',
    'caller_not_allowed',
    [],
    undefined,
    'Only the paired desktop holding the avatar lease can do that.'
  )
}

let subscriptionSeq = 0

/** The paired-host side of the avatar's hold: presence leases, the item stream, and releases. */
export const AVATAR_INBOX_METHODS = [
  defineMethod({
    name: 'avatarInbox.presence',
    permission: 'workspace',
    params: AvatarInboxPresenceParams,
    handler: (params, ctx): AvatarInboxPresenceResult => {
      const deviceId = assertRuntimePaired(ctx)
      const { hold } = requireAvatarInbox(ctx.runtime)
      assertLeaseHolder(hold, deviceId, 'presence')
      const ttlMs = Math.min(params.ttlMs, AVATAR_PRESENCE_TTL_MS)
      hold.setPresence(
        ttlMs === 0
          ? null
          : {
              avatarHostId: params.avatarHostId,
              expiresAt: Date.now() + ttlMs,
              holderDeviceId: deviceId
            }
      )
      return { held: hold.heldCount() }
    }
  }),
  defineStreamingMethod({
    name: 'avatarInbox.subscribe',
    permission: 'workspace',
    params: AvatarInboxSubscribeParams,
    handler: async (params, ctx, emit) => {
      assertRuntimePaired(ctx)
      const { feed } = requireAvatarInbox(ctx.runtime)
      await new Promise<void>((resolve) => {
        // An older paired desktop would read any other kind as an ask, so Needs-you-only kinds
        // stream only to a client that negotiated direct-items support.
        const directItems =
          ctx.clientCapabilities?.includes(AVATAR_INBOX_DIRECT_ITEMS_CAPABILITY) === true
        const stop = feed.subscribe(params.after, (event) => {
          if (event.kind !== 'item' || directItems || isAvatarItemKind(event.item.kind)) {
            emit(event)
          }
        })
        subscriptionSeq += 1
        ctx.runtime.registerSubscriptionCleanup(
          `avatar-inbox-${ctx.connectionId ?? 'inproc'}-${subscriptionSeq}`,
          () => {
            stop()
            resolve()
          },
          ctx.connectionId
        )
      })
    }
  }),
  defineMethod({
    name: 'avatarInbox.release',
    permission: 'workspace',
    params: AvatarInboxReleaseParams,
    handler: (params, ctx): AvatarInboxReleaseResult => {
      const deviceId = assertRuntimePaired(ctx)
      const { hold } = requireAvatarInbox(ctx.runtime)
      assertLeaseHolder(hold, deviceId, 'release')
      return hold.releaseLocal(params.itemIds, params.outcome)
    }
  })
]
