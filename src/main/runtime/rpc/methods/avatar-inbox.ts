import { guidesPairedLiaison } from '../../../../shared/avatar/avatar-rules'
import {
  AVATAR_PRESENCE_TTL_MS,
  isAvatarItemKind,
  type AvatarRule
} from '../../../../shared/avatar/avatar-types'
import {
  AvatarInboxAnswerLiaisonRulesParams,
  AvatarInboxPresenceParams,
  AvatarInboxReleaseParams,
  AvatarInboxSubscribeParams,
  type AvatarInboxPresenceResult,
  type AvatarInboxReleaseResult
} from '../../../../shared/rpc-contract/avatar-params'
import type { RuntimeConstructionServices } from '../../construction/runtime-construction-services'
import type { AvatarHold } from '../../../avatar/avatar-hold'
import type { AvatarHoldFeed } from '../../../avatar/avatar-hold-feed'
import { AvatarLiaisonRuleRequests } from '../../../avatar/avatar-liaison-rule-requests'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { hasRuntimePairedProvenance } from '../user-transport-provenance'

type AvatarInboxBinding = {
  hold: AvatarHold
  feed: AvatarHoldFeed
  rules: AvatarLiaisonRuleRequests
}

const avatarInboxes = new WeakMap<RuntimeConstructionServices, AvatarInboxBinding>()

export function bindAvatarInbox(
  runtime: RuntimeConstructionServices,
  binding: Omit<AvatarInboxBinding, 'rules'>
): void {
  const rules = new AvatarLiaisonRuleRequests(() => binding.hold.liveLease())
  avatarInboxes.set(runtime, { ...binding, rules })
}

export function readPairedAvatarLiaisonRules(
  runtime: RuntimeConstructionServices,
  workstreamId: string,
  precedentId?: string
): Promise<readonly AvatarRule[]> {
  return requireAvatarInbox(runtime).rules.read(workstreamId, precedentId)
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

export function assertAvatarInboxLeaseHolder(context: RpcContext): void {
  const deviceId = assertRuntimePaired(context)
  assertLeaseHolder(requireAvatarInbox(context.runtime).hold, deviceId, 'release')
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
              holderDeviceId: deviceId,
              ...(params.trackedWork === undefined ? {} : { trackedWork: params.trackedWork })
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
      const deviceId = assertRuntimePaired(ctx)
      const { feed, rules } = requireAvatarInbox(ctx.runtime)
      await new Promise<void>((resolve) => {
        // an older paired desktop would read any other kind as an ask
        const stop = feed.subscribe(params.after, (event) => {
          if (event.kind !== 'item' || isAvatarItemKind(event.item.kind)) {
            emit(event)
          }
        })
        const stopRules = params.liaisonRules ? rules.subscribe(deviceId, emit) : undefined
        subscriptionSeq += 1
        ctx.runtime.registerSubscriptionCleanup(
          `avatar-inbox-${ctx.connectionId ?? 'inproc'}-${subscriptionSeq}`,
          () => {
            stop()
            stopRules?.()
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
  }),
  defineMethod({
    name: 'avatarInbox.answerLiaisonRules',
    permission: 'workspace',
    params: AvatarInboxAnswerLiaisonRulesParams,
    handler: (params, ctx): { answered: true } => {
      const deviceId = assertRuntimePaired(ctx)
      const { hold, rules } = requireAvatarInbox(ctx.runtime)
      assertLeaseHolder(hold, deviceId, 'release')
      rules.reply(deviceId, params.requestId, params.rules.filter(guidesPairedLiaison))
      return { answered: true }
    }
  })
]
