import { AVATAR_PRESENCE_TTL_MS } from '../../../../shared/avatar/avatar-types'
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

/** Only the avatar host, connected as a paired desktop, may set presence or read and release items. */
function assertRuntimePaired(context: Pick<RpcContext, 'caller' | 'clientKind'>): void {
  if (!hasRuntimePairedProvenance(context.caller, context.clientKind)) {
    throw new PublicRpcError(
      'unauthorized',
      'caller_not_allowed',
      [],
      undefined,
      'Only a paired desktop can reach the avatar hold.'
    )
  }
}

let subscriptionSeq = 0

/** The paired-host side of the avatar's hold: presence leases, the item stream, and releases. */
export const AVATAR_INBOX_METHODS = [
  defineMethod({
    name: 'avatarInbox.presence',
    permission: 'workspace',
    params: AvatarInboxPresenceParams,
    handler: (params, ctx): AvatarInboxPresenceResult => {
      assertRuntimePaired(ctx)
      const { hold } = requireAvatarInbox(ctx.runtime)
      const ttlMs = Math.min(params.ttlMs, AVATAR_PRESENCE_TTL_MS)
      hold.setPresence(
        ttlMs === 0 ? null : { avatarHostId: params.avatarHostId, expiresAt: Date.now() + ttlMs }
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
        const stop = feed.subscribe(params.after, emit)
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
      assertRuntimePaired(ctx)
      return requireAvatarInbox(ctx.runtime).hold.releaseLocal(params.itemIds, params.outcome)
    }
  })
]
