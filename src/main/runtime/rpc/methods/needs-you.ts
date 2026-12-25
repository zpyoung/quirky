import {
  AVATAR_UNSETTLEABLE_KINDS,
  type PendingOwnerAnswer
} from '../../../../shared/avatar/avatar-types'
import {
  holdKeyOf,
  parseHoldKey,
  type ParsedHoldKey
} from '../../../../shared/avatar/avatar-hold-keys'
import {
  acceptsTerminalReply,
  type NeedsYouItem,
  type NeedsYouResolution
} from '../../../../shared/needs-you/needs-you-types'
import {
  NeedsYouAnswerParams,
  NeedsYouCancelParams,
  NeedsYouClearParams,
  NeedsYouRecentParams,
  NeedsYouSnapshotParams,
  NeedsYouSubscribeParams,
  type NeedsYouAnswerResult,
  type NeedsYouCancelResult,
  type NeedsYouClearResult,
  type NeedsYouRecentResult,
  type NeedsYouRpcErrorCode,
  type NeedsYouSnapshotResult
} from '../../../../shared/rpc-contract/needs-you-params'
import type { StableErrorCode } from '../../../../shared/public-rpc/error-contract'
import {
  AvatarItemActionError,
  isWatcherDismissal,
  runItemAction,
  type AvatarItemAnswer
} from '../../../avatar/avatar-item-actions'
import type { AvatarItemActionRunner } from '../../../avatar/avatar-item-actions'
import { AvatarRpcCallError, isLocalAvatarHost } from '../../../avatar/avatar-rpc-port'
import { AvatarSettlementError, type AvatarSettlement } from '../../../avatar/avatar-settle'
import {
  answerLabelFor,
  isCancellable,
  runCancelAction
} from '../../../needs-you/needs-you-actions'
import type { NeedsYouFeed } from '../../../needs-you/needs-you-feed'
import { getNeedsYouLedger, type NeedsYouLedger } from '../../../needs-you/needs-you-ledger'
import { pluginApprovalBrokerFor } from '../../../needs-you/plugin-approval-brokers'
import type { RuntimeConstructionServices } from '../../construction/runtime-construction-services'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import {
  hasRuntimePairedProvenance,
  hasUserTransportProvenance
} from '../user-transport-provenance'
import { recordAvatarUserAnswer } from './avatar'
import { answerNeedsYouChatPrompt } from './needs-you-chat-prompt'
import { answerTerminalQuestion } from '../../../needs-you/terminal-question-answer'
import { projectNeedsYouApproval } from './needs-you-approval-projection'

const feeds = new WeakMap<RuntimeConstructionServices, NeedsYouFeed>()

/** Binds the host's change feed to its runtime, for `needsYou.subscribe`. */
export function bindNeedsYouFeed(runtime: RuntimeConstructionServices, feed: NeedsYouFeed): void {
  feeds.set(runtime, feed)
}

type NeedsYouAnswerBinding = {
  settlement: AvatarSettlement
  /** Runs an answer's action with the caller's own identity, so user-only methods see you. */
  userRunner(
    context: Pick<RpcContext, 'caller' | 'clientKind' | 'pairedDeviceId' | 'clientCapabilities'>
  ): AvatarItemActionRunner
}

const answerBindings = new WeakMap<RuntimeConstructionServices, NeedsYouAnswerBinding>()

/** Binds the avatar's settlement and user runner, which `needsYou.answer` delegates to. */
export function bindNeedsYouAnswers(
  runtime: RuntimeConstructionServices,
  binding: NeedsYouAnswerBinding
): void {
  answerBindings.set(runtime, binding)
}

const STABLE_CODE_FOR: Record<NeedsYouRpcErrorCode, StableErrorCode> = {
  caller_not_allowed: 'unauthorized',
  item_not_found: 'not_found',
  item_already_resolved: 'conflict',
  item_answer_on_source: 'conflict',
  item_not_answerable: 'conflict',
  item_not_cancellable: 'conflict',
  runtime_unavailable: 'unavailable'
}

function needsYouError(
  code: NeedsYouRpcErrorCode,
  message: string,
  data?: Record<string, unknown>
): PublicRpcError {
  return new PublicRpcError(STABLE_CODE_FOR[code], code, [], data, message)
}

function requireLedger(): NeedsYouLedger {
  const ledger = getNeedsYouLedger()
  if (ledger === null) {
    throw needsYouError('runtime_unavailable', 'Needs you is unavailable on this runtime.')
  }
  return ledger
}

function requireFeed(runtime: RuntimeConstructionServices): NeedsYouFeed {
  const feed = feeds.get(runtime)
  if (feed === undefined) {
    throw needsYouError('runtime_unavailable', 'Needs you is unavailable on this runtime.')
  }
  return feed
}

function requireAnswers(runtime: RuntimeConstructionServices): NeedsYouAnswerBinding {
  const binding = answerBindings.get(runtime)
  if (binding === undefined) {
    throw needsYouError('runtime_unavailable', 'Needs you is unavailable on this runtime.')
  }
  return binding
}

/** You, on the desktop or a paired phone, or a paired desktop acting for you on this host. */
function assertActor(context: Pick<RpcContext, 'caller' | 'clientKind'>): void {
  if (
    hasUserTransportProvenance(context.caller, context.clientKind) ||
    hasRuntimePairedProvenance(context.caller, context.clientKind)
  ) {
    return
  }
  throw needsYouError('caller_not_allowed', 'Only you can answer or cancel what waits on you.')
}

/** Reads are open to the actors above and to local scripts, never to an agent's own session. */
function assertReader(context: Pick<RpcContext, 'caller' | 'clientKind'>): void {
  if (context.caller?.kind === 'local-cli') {
    return
  }
  if (
    hasUserTransportProvenance(context.caller, context.clientKind) ||
    hasRuntimePairedProvenance(context.caller, context.clientKind)
  ) {
    return
  }
  throw needsYouError(
    'caller_not_allowed',
    'Only you or a local script can read what waits on you.'
  )
}

/** Past this a resolution no longer fits the `ownerApprovals.changes` result. */
const PLUGIN_ANSWER_TEXT_MAX = 4000

/**
 * Checks a plugin approval's answer before the item is claimed and returns what resolves it. An
 * approval with a floor is a person's to decide, so a runtime-paired caller is refused and the
 * item stays open; so does one whose plugin has not resubmitted since this host started.
 */
function preparePluginApprovalAnswer(
  context: RpcContext,
  item: NeedsYouItem,
  key: Extract<ParsedHoldKey, { kind: 'plugin-approval' }>,
  answer: AvatarItemAnswer
): { stored: PendingOwnerAnswer; carryOut: () => void } {
  if (!isLocalAvatarHost(item.hostId)) {
    throw needsYouError('item_answer_on_source', 'Answer this on the host it came from.', {
      hostId: item.hostId
    })
  }
  if (item.floor !== null && !hasUserTransportProvenance(context.caller, context.clientKind)) {
    throw needsYouError('caller_not_allowed', 'Only a person can decide this.')
  }
  const broker = pluginApprovalBrokerFor(context.runtime)
  const current = () => ({ item: getNeedsYouLedger()?.get(item.id) ?? item })
  const options = item.answerOptions ?? []
  const { optionId, text } = answer
  const fits =
    optionId === undefined
      ? item.answerShape === 'options' && text !== undefined
      : options.some((option) => option.id === optionId) || broker?.hasOption(key, optionId)
  if (
    (!fits && broker?.status(key) === 'pending') ||
    (text?.length ?? 0) > PLUGIN_ANSWER_TEXT_MAX
  ) {
    throw needsYouError('item_not_answerable', 'That answer does not fit this approval.')
  }
  const status = broker?.status(key) ?? 'unknown'
  if (status === 'resolved') {
    getNeedsYouLedger()?.resolve(item.holdKey)
    throw needsYouError('item_already_resolved', 'That approval was already decided.', current())
  }
  if (!broker || status === 'unknown') {
    throw needsYouError(
      'runtime_unavailable',
      'The plugin that asked has not reconnected yet. Try again shortly.'
    )
  }
  const actor = hasRuntimePairedProvenance(context.caller, context.clientKind)
    ? 'paired-desktop'
    : context.clientKind === 'mobile'
      ? 'phone'
      : 'desktop'
  const stored = broker.prepareAnswer({ ...key, ...answer, actor })
  if (!stored) {
    throw needsYouError('item_already_resolved', 'That approval is no longer waiting.', current())
  }
  return {
    stored,
    carryOut: () => {
      const resolved = broker.resolve({ ...key, ...answer, actor, stored })
      if (!resolved.ok) {
        throw needsYouError(
          'item_already_resolved',
          'That approval is no longer waiting.',
          current()
        )
      }
    }
  }
}

function toPublicError(error: unknown): unknown {
  if (error instanceof AvatarSettlementError) {
    if (error.code === 'item_answer_on_source') {
      return needsYouError('item_answer_on_source', error.message, error.data)
    }
    if (error.code === 'item_not_found') {
      return needsYouError('item_not_found', error.message, error.data)
    }
    return needsYouError('item_not_answerable', error.message, error.data)
  }
  if (error instanceof AvatarItemActionError) {
    return needsYouError('item_not_answerable', error.message, { reason: error.reason })
  }
  if (error instanceof AvatarRpcCallError) {
    return new PublicRpcError(
      error.unreachable ? 'unavailable' : 'conflict',
      error.code,
      [],
      undefined,
      error.message
    )
  }
  return error
}

function hasEnded(item: Pick<NeedsYouItem, 'state'>): boolean {
  return item.state === 'resolved' || item.state === 'settled'
}

let subscriptionSeq = 0

async function hostLabel(runtime: RpcContext['runtime']): Promise<string> {
  await runtime.machineNameReady()
  const { machineName } = runtime.getStatus()
  return typeof machineName === 'string' && machineName.length > 0 ? machineName : 'This computer'
}

/** The Needs you ledger over RPC: reads and the live feed, and your answers, clears and cancels. */
export const NEEDS_YOU_METHODS = [
  defineMethod({
    name: 'needsYou.snapshot',
    permission: 'workspace',
    params: NeedsYouSnapshotParams,
    handler: async (_params, context): Promise<NeedsYouSnapshotResult> => {
      assertReader(context)
      const ledger = requireLedger()
      return {
        items: ledger.snapshot().map((item) => projectNeedsYouApproval(item, context)),
        hostLabel: await hostLabel(context.runtime)
      }
    }
  }),
  defineStreamingMethod({
    name: 'needsYou.subscribe',
    permission: 'workspace',
    params: NeedsYouSubscribeParams,
    handler: async (params, context, emit) => {
      assertReader(context)
      const feed = requireFeed(context.runtime)
      await new Promise<void>((resolve) => {
        const stop = feed.subscribe(params.after, (frame) =>
          emit(
            frame.type === 'item'
              ? { ...frame, item: projectNeedsYouApproval(frame.item, context) }
              : frame
          )
        )
        if (stop === null) {
          resolve()
          return
        }
        subscriptionSeq += 1
        context.runtime.registerSubscriptionCleanup(
          `needs-you-${context.connectionId ?? 'inproc'}-${subscriptionSeq}`,
          () => {
            stop()
            resolve()
          },
          context.connectionId
        )
      })
    }
  }),
  defineMethod({
    name: 'needsYou.recent',
    permission: 'workspace',
    params: NeedsYouRecentParams,
    handler: (_params, context): NeedsYouRecentResult => {
      assertReader(context)
      return {
        items: requireLedger()
          .recent(Date.now())
          .map((item) => projectNeedsYouApproval(item, context))
      }
    }
  }),
  defineMethod({
    name: 'needsYou.answer',
    permission: 'workspace',
    params: NeedsYouAnswerParams,
    handler: async (params, context): Promise<NeedsYouAnswerResult> => {
      assertActor(context)
      const ledger = requireLedger()
      let item: NeedsYouItem | null
      if ('chatPrompt' in params) {
        const { sessionId, promptId, epoch, revision } = params.chatPrompt
        const holdKey = holdKeyOf({ kind: 'chat-prompt', sessionId, promptId })
        item = ledger.openItemForHoldKey(holdKey)
        if (
          item?.kind !== 'chat-prompt' ||
          item.source.chatPrompt?.epoch !== epoch ||
          item.source.chatPrompt.revision !== revision
        ) {
          throw needsYouError('item_already_resolved', 'That chat request is no longer waiting.')
        }
      } else {
        item = ledger.get(params.itemId)
        if (item === null) {
          throw needsYouError('item_not_found', `No item ${params.itemId}.`)
        }
      }
      if (hasEnded(item)) {
        throw needsYouError('item_already_resolved', 'That item already ended.', { item })
      }
      if (projectNeedsYouApproval(item, context).answerShape !== item.answerShape) {
        throw needsYouError(
          'item_answer_on_source',
          item.review === undefined
            ? 'Open its source to read the full command before deciding.'
            : 'Update Quirky on this device to review the whole change before deciding.'
        )
      }
      const isChatPrompt = item.kind === 'chat-prompt'
      if (item.answerShape === 'none' && !isChatPrompt && !acceptsTerminalReply(item)) {
        throw needsYouError('item_not_answerable', 'This item is answered at its source.')
      }
      if (
        !isLocalAvatarHost(item.hostId) &&
        AVATAR_UNSETTLEABLE_KINDS.some((k) => k === item.kind)
      ) {
        throw needsYouError('item_answer_on_source', 'Answer this on the host it came from.', {
          hostId: item.hostId
        })
      }
      if (params.answers !== undefined && !isChatPrompt) {
        throw needsYouError(
          'item_not_answerable',
          'Structured answers are only for chat questions.'
        )
      }
      if (
        params.optionId === undefined &&
        params.text === undefined &&
        params.answers === undefined
      ) {
        throw new PublicRpcError(
          'invalid_argument',
          'answer_required',
          [],
          undefined,
          'Send an option or text.'
        )
      }
      const parsedKey = parseHoldKey(item.holdKey)
      const pluginKey = parsedKey?.kind === 'plugin-approval' ? parsedKey : null
      // a plugin's own `reject` option is a plain button, with nowhere to type a reason
      if (
        params.optionId === 'reject' &&
        item.floor !== null &&
        params.text === undefined &&
        !(pluginKey && item.answerShape === 'options')
      ) {
        throw new PublicRpcError(
          'invalid_argument',
          'reject_requires_reason',
          [],
          undefined,
          'Rejecting this needs a reason.'
        )
      }
      const answer = {
        ...(params.optionId === undefined ? {} : { optionId: params.optionId }),
        ...(params.text === undefined ? {} : { text: params.text })
      }
      const label = answerLabelFor(item, answer)
      // a plugin's item reaches every client and Recent, so it never carries the words you typed
      const answerLabel = pluginKey && label === params.text ? undefined : label
      const resolution: NeedsYouResolution = {
        by: 'you',
        surface: isChatPrompt && context.clientKind === 'mobile' ? 'phone' : params.surface,
        ...(answerLabel === undefined ? {} : { answerLabel }),
        reason: isWatcherDismissal(item, answer) ? 'cleared' : 'answered',
        at: Date.now()
      }
      const plugin = pluginKey
        ? preparePluginApprovalAnswer(context, item, pluginKey, answer)
        : null
      // one write claims the item and keeps a plugin's answer: this is the acceptance
      const claim = ledger.claim(item.id, resolution, plugin?.stored)
      if (claim.status === 'not-found') {
        throw needsYouError('item_not_found', `No item ${item.id}.`)
      }
      if (claim.status === 'resolved') {
        throw needsYouError('item_already_resolved', 'Someone already answered this.', {
          item: claim.item
        })
      }
      try {
        if (isChatPrompt) {
          await answerNeedsYouChatPrompt(context, claim.item, params)
          ledger.resolveItem(item.id)
          recordAvatarUserAnswer(context.runtime, item.id, {
            ...answer,
            ...(params.answers === undefined ? {} : { answers: params.answers })
          })
        } else if (item.kind === 'permission') {
          await answerTerminalQuestion(context, claim.item, answer)
          ledger.resolve(item.holdKey)
          recordAvatarUserAnswer(context.runtime, item.id, answer)
        } else if (plugin !== null) {
          plugin.carryOut()
          ledger.resolve(item.holdKey)
          // the avatar's log and prompt are readable by others, so typed words stay out
          recordAvatarUserAnswer(context.runtime, item.id, { optionId: answer.optionId })
        } else {
          const binding = requireAnswers(context.runtime)
          const run = binding.userRunner(context)
          if (binding.settlement.itemForSettle(item.id) === null) {
            await runItemAction(run, claim.item, answer, 'user')
            ledger.resolve(item.holdKey)
            recordAvatarUserAnswer(context.runtime, item.id, answer)
          } else {
            await binding.settlement.answer({ itemId: item.id, ...answer }, run)
          }
        }
      } catch (error) {
        ledger.unclaim(item.id, resolution)
        throw toPublicError(error)
      }
      if (!isChatPrompt) {
        ledger.publish(item.id)
      }
      return { item: ledger.get(item.id) ?? claim.item }
    }
  }),
  defineMethod({
    name: 'needsYou.clear',
    permission: 'workspace',
    params: NeedsYouClearParams,
    handler: (params, context): NeedsYouClearResult => {
      assertActor(context)
      const target = 'all' in params ? { all: true as const } : { itemIds: params.itemIds }
      return { cleared: requireLedger().clearUpdates(target, 'you', params.surface) }
    }
  }),
  defineMethod({
    name: 'needsYou.cancel',
    permission: 'workspace',
    params: NeedsYouCancelParams,
    handler: async (params, context): Promise<NeedsYouCancelResult> => {
      assertActor(context)
      const ledger = requireLedger()
      const item = ledger.get(params.itemId)
      if (item === null) {
        throw needsYouError('item_not_found', `No item ${params.itemId}.`)
      }
      if (hasEnded(item)) {
        throw needsYouError('item_already_resolved', 'That item already ended.', { item })
      }
      if (item.kind === 'chat-prompt' && !isLocalAvatarHost(item.hostId)) {
        throw needsYouError('item_answer_on_source', 'Stop this on the host it came from.', {
          hostId: item.hostId
        })
      }
      if (!isCancellable(item)) {
        throw needsYouError(
          'item_not_cancellable',
          'This item has nothing to cancel at its source.'
        )
      }
      const resolution: NeedsYouResolution = {
        by: 'you',
        surface: params.surface,
        reason: 'withdrawn',
        at: Date.now()
      }
      const claim = ledger.claim(item.id, resolution)
      if (claim.status === 'not-found') {
        throw needsYouError('item_not_found', `No item ${params.itemId}.`)
      }
      if (claim.status === 'resolved') {
        throw needsYouError('item_already_resolved', 'Someone already ended this.', {
          item: claim.item
        })
      }
      try {
        await runCancelAction(requireAnswers(context.runtime).userRunner(context), claim.item)
      } catch (error) {
        ledger.unclaim(item.id, resolution)
        throw toPublicError(error)
      }
      if (item.kind === 'chat-prompt') {
        ledger.resolveItem(item.id)
      } else {
        ledger.resolve(item.holdKey)
      }
      return { item: ledger.get(item.id) ?? claim.item }
    }
  })
]
