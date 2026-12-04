import {
  AvatarLogParams,
  AvatarRulesParams,
  type AvatarLogResult,
  type AvatarRulesResult
} from '../../../../shared/rpc-contract/avatar-params'
import type { StandingRule } from '../../../../shared/fork-workstreams/workstream-decision-types'
import type { RuntimeConstructionServices } from '../../construction/runtime-construction-services'
import type { AvatarStores } from '../../../avatar/avatar-stores'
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

/** Store-backed reads of the avatar's log and rules. Mutations and live state belong to the avatar runtime. */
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
  })
]
