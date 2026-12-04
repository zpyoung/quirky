import {
  AvatarLogParams,
  AvatarRulesParams,
  AvatarSetEnabledParams,
  AvatarThreadParams,
  type AvatarLogResult,
  type AvatarRulesResult,
  type AvatarSetEnabledResult,
  type AvatarThreadResult
} from '../../../../shared/rpc-contract/avatar-params'
import type { StandingRule } from '../../../../shared/fork-workstreams/workstream-decision-types'
import type { RuntimeConstructionServices } from '../../construction/runtime-construction-services'
import type { AvatarStores } from '../../../avatar/avatar-stores'
import type { AvatarRuntime } from '../../../avatar/avatar-runtime'
import { defineMethod, type RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { hasUserTransportProvenance } from '../user-transport-provenance'
import { requireWorkstreamService } from './fork-workstreams/workstreams'

// keyed by the root runtime class so mixin layers below QuirkyRuntimeService can look it up
const avatarStores = new WeakMap<RuntimeConstructionServices, AvatarStores>()

export function bindAvatarStores(runtime: RuntimeConstructionServices, stores: AvatarStores): void {
  avatarStores.set(runtime, stores)
}

function requireAvatarStores(runtime: RuntimeConstructionServices): AvatarStores {
  const stores = avatarStores.get(runtime)
  if (!stores) {
    throw new PublicRpcError(
      'unavailable',
      'runtime_unavailable',
      [],
      undefined,
      'The avatar is unavailable on this runtime.'
    )
  }
  return stores
}

const avatarRuntimes = new WeakMap<RuntimeConstructionServices, AvatarRuntime>()

export function bindAvatarRuntime(
  runtime: RuntimeConstructionServices,
  avatar: AvatarRuntime
): void {
  avatarRuntimes.set(runtime, avatar)
}

/** The avatar's session lives only on a desktop host; anywhere else it reads as disabled. */
function requireAvatarRuntime(runtime: RuntimeConstructionServices): AvatarRuntime {
  const avatar = avatarRuntimes.get(runtime)
  if (!avatar) {
    throw new PublicRpcError(
      'unavailable',
      'avatar_disabled',
      [],
      undefined,
      'The avatar runs only on a desktop host.'
    )
  }
  return avatar
}

/** Your own client only: the desktop UI or a paired phone, never a local socket caller. */
function assertAvatarUser(context: Pick<RpcContext, 'caller' | 'clientKind'>): void {
  if (!hasUserTransportProvenance(context.caller, context.clientKind)) {
    throw new PublicRpcError(
      'unauthorized',
      'caller_not_allowed',
      [],
      undefined,
      'Only the user can do this.'
    )
  }
}

/** Read-only avatar state is open to you (desktop or paired phone) and to local scripts. */
function assertAvatarReader(context: Pick<RpcContext, 'caller' | 'clientKind'>): void {
  if (hasUserTransportProvenance(context.caller, context.clientKind)) {
    return
  }
  if (context.caller?.kind === 'local-cli') {
    return
  }
  throw new PublicRpcError(
    'unauthorized',
    'caller_not_allowed',
    [],
    undefined,
    'Only the user or a local script can read avatar state.'
  )
}

async function workstreamRules(
  runtime: RuntimeConstructionServices
): Promise<AvatarRulesResult['workstreamRules']> {
  let service: ReturnType<typeof requireWorkstreamService>
  try {
    service = requireWorkstreamService(runtime)
  } catch {
    return []
  }
  const summaries = await service.list({})
  return summaries.flatMap((summary) => {
    let rules: StandingRule[]
    try {
      rules = (service.get(summary.id).workstream.rules ?? []).filter(
        (rule) => rule.removedAt === null
      )
    } catch {
      return []
    }
    return rules.length === 0 ? [] : [{ workstreamId: summary.id, rules }]
  })
}

/** The avatar's log and rules from its store, and its chat and on/off switch from the avatar runtime. */
export const AVATAR_METHODS = [
  defineMethod({
    name: 'avatar.log',
    permission: 'workspace',
    params: AvatarLogParams,
    handler: (params, context): AvatarLogResult => {
      assertAvatarReader(context)
      return { entries: requireAvatarStores(context.runtime).log.list(params) }
    }
  }),
  defineMethod({
    name: 'avatar.rules',
    permission: 'workspace',
    params: AvatarRulesParams,
    handler: async (_params, context): Promise<AvatarRulesResult> => {
      assertAvatarReader(context)
      const rules = requireAvatarStores(context.runtime).rules.listLive()
      return { rules, workstreamRules: await workstreamRules(context.runtime) }
    }
  }),
  defineMethod({
    name: 'avatar.thread',
    permission: 'workspace',
    params: AvatarThreadParams,
    handler: async (_params, context): Promise<AvatarThreadResult> => {
      assertAvatarUser(context)
      const avatar = requireAvatarRuntime(context.runtime)
      const thread = await avatar.thread()
      if (thread) {
        return thread
      }
      const { downReason } = avatar.state()
      throw new PublicRpcError(
        'unavailable',
        downReason === 'no-eligible-engine' ? 'no_eligible_engine' : 'avatar_disabled',
        [],
        { downReason },
        'The avatar has no chat right now.'
      )
    }
  }),
  defineMethod({
    name: 'avatar.setEnabled',
    permission: 'workspace',
    params: AvatarSetEnabledParams,
    handler: async (params, context): Promise<AvatarSetEnabledResult> => {
      assertAvatarUser(context)
      await requireAvatarRuntime(context.runtime).setEnabled(params.enabled)
    }
  })
]
