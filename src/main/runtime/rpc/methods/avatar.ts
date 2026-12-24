import { z } from 'zod'
import { parseHoldKey } from '../../../../shared/avatar/avatar-hold-keys'
import { inboxItemSchema } from '../../../../shared/avatar/avatar-schema'
import {
  AvatarAnswerParams,
  AvatarCheckGetParams,
  AvatarLogParams,
  AvatarReopenParams,
  AvatarRuleConfirmParams,
  AvatarRuleRemoveParams,
  AvatarRulesParams,
  AvatarSetEnabledParams,
  AvatarStateParams,
  AvatarThreadParams,
  type AvatarAnswerResult,
  type AvatarCheckGetResult,
  type AvatarLogResult,
  type AvatarReopenResult,
  type AvatarRuleConfirmResult,
  type AvatarRulesResult,
  type AvatarRpcErrorCode,
  type AvatarSetEnabledResult,
  type AvatarStateResult,
  type AvatarThreadResult
} from '../../../../shared/rpc-contract/avatar-params'
import type { StableErrorCode } from '../../../../shared/public-rpc/error-contract'
import type { RuntimeConstructionServices } from '../../construction/runtime-construction-services'
import type { AvatarStores } from '../../../avatar/avatar-stores'
import { readAvatarState } from '../../../avatar/avatar-inbox'
import { AvatarPassThrough } from '../../../avatar/avatar-pass-through'
import { readRuntimeAvatarRules } from '../../../avatar/avatar-rule-read'
import type { AvatarItemActionRunner } from '../../../avatar/avatar-item-actions'
import { AvatarRpcCallError } from '../../../avatar/avatar-rpc-port'
import { AvatarSettlementError, type AvatarSettlement } from '../../../avatar/avatar-settle'
import type { AvatarRuntime } from '../../../avatar/avatar-runtime'
import { defineMethod, type RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { hasUserTransportProvenance } from '../user-transport-provenance'

// log retention is 30 days, so older weeks would read as empty
const AVATAR_STATE_PASS_THROUGH_WEEKS = 4
const answerResultSchema = z.object({ item: inboxItemSchema })

// keyed by the root runtime class so mixin layers below QuirkyRuntimeService can look it up
const avatarStores = new WeakMap<RuntimeConstructionServices, AvatarStores>()

export function bindAvatarStores(runtime: RuntimeConstructionServices, stores: AvatarStores): void {
  avatarStores.set(runtime, stores)
}

/**
 * True when this runtime's avatar has at least one confirmed rule; false when it has no stores.
 * An unreadable rule store counts as having one, since a spare turn costs less than a skipped rule.
 */
export function hasConfirmedAvatarRule(runtime: RuntimeConstructionServices): boolean {
  try {
    return (avatarStores.get(runtime)?.rules.listActive().length ?? 0) > 0
  } catch (error) {
    console.warn('[avatar] could not read confirmed rules', error)
    return true
  }
}

/** Records a successful Needs you answer that did not go through avatar settlement. */
export function recordAvatarUserAnswer(
  runtime: RuntimeConstructionServices,
  itemId: string,
  answer: Record<string, unknown>,
  method = 'needsYou.answer'
): void {
  try {
    avatarStores.get(runtime)?.log.append({
      kind: 'user-acted',
      target: null,
      body: { method, itemId, answer }
    })
  } catch (error) {
    console.warn('[avatar] an item answer could not be recorded', { itemId, error: String(error) })
  }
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

type AvatarUserBinding = {
  settlement: AvatarSettlement
  /** Runs an answer's action with the caller's own identity. */
  userRunner(
    context: Pick<RpcContext, 'caller' | 'clientKind' | 'pairedDeviceId'>
  ): AvatarItemActionRunner
}

const avatarUserBindings = new WeakMap<RuntimeConstructionServices, AvatarUserBinding>()

export function bindAvatarSettlement(
  runtime: RuntimeConstructionServices,
  binding: AvatarUserBinding
): void {
  avatarUserBindings.set(runtime, binding)
}

function requireUserBinding(runtime: RuntimeConstructionServices): AvatarUserBinding {
  const binding = avatarUserBindings.get(runtime)
  if (!binding) {
    throw new PublicRpcError(
      'unavailable',
      'runtime_unavailable',
      [],
      undefined,
      'The avatar is unavailable on this runtime.'
    )
  }
  return binding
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

/** Read-only avatar state is open to you (desktop or paired phone), local scripts, and the avatar. */
function assertAvatarReader(context: Pick<RpcContext, 'caller' | 'clientKind'>): void {
  if (hasUserTransportProvenance(context.caller, context.clientKind)) {
    return
  }
  if (context.caller?.kind === 'local-cli' || context.caller?.kind === 'avatar') {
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

/** The avatar's chat, switch, items and rules are yours alone: the desktop UI or your paired phone. */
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

const STABLE_CODE_FOR: Record<AvatarRpcErrorCode, StableErrorCode> = {
  caller_not_allowed: 'unauthorized',
  item_not_found: 'not_found',
  item_state: 'conflict',
  item_answer_on_source: 'conflict',
  rule_not_found: 'not_found',
  rule_scope: 'invalid_argument',
  avatar_cannot_settle: 'conflict',
  avatar_disabled: 'unavailable',
  no_eligible_engine: 'unavailable'
}

async function asPublicError<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof AvatarSettlementError) {
      throw new PublicRpcError(
        STABLE_CODE_FOR[error.code],
        error.code,
        [],
        error.data,
        error.message
      )
    }
    if (error instanceof AvatarRpcCallError) {
      throw new PublicRpcError(
        error.unreachable ? 'unavailable' : 'conflict',
        error.code,
        [],
        undefined,
        error.message
      )
    }
    throw error
  }
}

/** Store-backed reads of the avatar's state, log, rules and claim checks, your answers to its items and rules, and its chat and on/off switch from the avatar runtime. */
export const AVATAR_METHODS = [
  defineMethod({
    name: 'avatar.state',
    permission: 'workspace',
    params: AvatarStateParams,
    handler: (_params, context): AvatarStateResult => {
      assertAvatarReader(context)
      const avatar = requireAvatarRuntime(context.runtime)
      const stores = requireAvatarStores(context.runtime)
      const passThrough = new AvatarPassThrough(stores.database)
      return {
        ...readAvatarState(avatar.state(), stores.inbox),
        passThrough: {
          weekly: passThrough.weekly(AVATAR_STATE_PASS_THROUGH_WEEKS),
          baseline: passThrough.baseline()
        }
      }
    }
  }),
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
    handler: (_params, context): Promise<AvatarRulesResult> => {
      assertAvatarReader(context)
      return readRuntimeAvatarRules(context.runtime, requireAvatarStores(context.runtime).rules)
    }
  }),
  defineMethod({
    name: 'avatar.checkGet',
    permission: 'workspace',
    params: AvatarCheckGetParams,
    handler: (params, context): AvatarCheckGetResult => {
      assertAvatarUser(context)
      return { check: requireAvatarStores(context.runtime).checks.get(params.checkId) }
    }
  }),
  defineMethod({
    name: 'avatar.answer',
    permission: 'workspace',
    params: AvatarAnswerParams,
    handler: (params, context): Promise<AvatarAnswerResult> => {
      assertAvatarUser(context)
      const binding = requireUserBinding(context.runtime)
      const item = binding.settlement.itemForSettle(params.itemId)
      if (item && parseHoldKey(item.holdKey)?.kind === 'plugin-approval') {
        return asPublicError(async () =>
          answerResultSchema.parse(
            await binding.userRunner(context)(item.hostId, 'needsYou.answer', {
              ...params,
              itemId: item.remoteItemId ?? item.id,
              surface: context.clientKind === 'mobile' ? 'phone' : 'desktop'
            })
          )
        )
      }
      return asPublicError(() => binding.settlement.answer(params, binding.userRunner(context)))
    }
  }),
  defineMethod({
    name: 'avatar.reopen',
    permission: 'workspace',
    params: AvatarReopenParams,
    handler: (params, context): Promise<AvatarReopenResult> => {
      assertAvatarUser(context)
      const binding = requireUserBinding(context.runtime)
      return asPublicError(() => binding.settlement.reopen(params))
    }
  }),
  defineMethod({
    name: 'avatar.ruleConfirm',
    permission: 'workspace',
    params: AvatarRuleConfirmParams,
    handler: (params, context): Promise<AvatarRuleConfirmResult> => {
      assertAvatarUser(context)
      const binding = requireUserBinding(context.runtime)
      return asPublicError(() => binding.settlement.confirmRule(params))
    }
  }),
  defineMethod({
    name: 'avatar.ruleRemove',
    permission: 'workspace',
    params: AvatarRuleRemoveParams,
    handler: async (params, context): Promise<void> => {
      assertAvatarUser(context)
      const binding = requireUserBinding(context.runtime)
      await asPublicError(() => binding.settlement.removeRuleForUser(params))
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
