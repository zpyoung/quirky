import { z } from 'zod'
import { avatarTargetSchema } from '../../shared/avatar/avatar-schema'
import type { AvatarRuleCondition } from '../../shared/avatar/avatar-floor-lifting'
import {
  scopeNeedsItemHost,
  settleRefusal,
  type AvatarRuleContext
} from '../../shared/avatar/avatar-rules'
import {
  AVATAR_UNSETTLEABLE_KINDS,
  type ActionRulePattern,
  type AvatarDirective,
  type AvatarRule,
  type InboxItem,
  type AvatarCoverableKind,
  type InboxItemState,
  type RuleScope
} from '../../shared/avatar/avatar-types'
import type { AvatarRpcErrorCode } from '../../shared/rpc-contract/avatar-params'
import type { NeedsYouResolution } from '../../shared/needs-you/needs-you-types'
import { getNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { createTimeOrderedId } from '../time-ordered-id'
import {
  AvatarGateError,
  type AvatarHoldPort,
  type AvatarInHostContext,
  type AvatarInHostPort
} from './avatar-gate'
import {
  AvatarItemActionError,
  isForwardedKind,
  runItemAction,
  type AvatarItemActionRunner,
  type AvatarItemAnswer
} from './avatar-item-actions'
import { titleOf } from './avatar-offer-inputs'
import { confirmedRuleAction, scopeNarrowsOrEquals } from './avatar-rule-confirmation'
import { proposeAvatarRule, removeAvatarRuleAfterGate } from './avatar-rule-suggestions'
import { AVATAR_LOCAL_HOST_ID, isLocalAvatarHost, type AvatarRpcPort } from './avatar-rpc-port'
import type { AvatarStores } from './avatar-stores'
import { resolveInboxItemRuleContext } from './avatar-target-resolution'

/** A refusal of one of your `avatar.*` calls; the RPC layer turns it into a wire error. */
export class AvatarSettlementError extends Error {
  constructor(
    readonly code: AvatarRpcErrorCode,
    message: string,
    readonly data?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'AvatarSettlementError'
  }
}

export type AvatarSettlementDeps = {
  stores: AvatarStores
  /** The avatar's own way to methods, used by `avatar_settle`. */
  rpc: AvatarRpcPort
  hold: AvatarHoldPort
  /** Builds and sends a batch; absent until the inbox runs, and `avatar_pass` is refused meanwhile. */
  pass?: (args: { itemIds: string[]; summary?: string }) => Promise<{ batchId: string }>
  /** Sends text to a workstream's running liaison; throws when it isn't running. */
  messageLiaison?: (workstreamId: string, text: string) => Promise<void>
  /** Told after your answer resolves an item, so a batch whose items have all resolved is dismissed. */
  onResolved?: () => void
  /** Where a repo sits on this host's disk, so a confirmed command pattern can record its script. */
  repoPath?: (repoId: string) => string | null
  now?: () => number
}

/** The hold's deadline or lease end can move a claimed item between these while its action runs. */
const ANSWERABLE_STATES: readonly InboxItemState[] = [
  'direct',
  'held',
  'batched',
  'delivered-direct'
]

const SettleArgs = z.object({
  itemId: z.string(),
  ruleId: z.string(),
  answer: z.object({ optionId: z.string().optional(), text: z.string().optional() })
})
const PassArgs = z.object({ itemIds: z.array(z.string()), summary: z.string().optional() })
const DirectiveArgs = z.object({
  text: z.string(),
  until: z.string().optional(),
  target: avatarTargetSchema.optional()
})
const LiaisonArgs = z.object({ workstreamId: z.string(), text: z.string() })

function isSourceOnlyKind(kind: InboxItem['kind']): boolean {
  return AVATAR_UNSETTLEABLE_KINDS.some((sourceOnly) => sourceOnly === kind)
}

function cannotSettle(reason: string, detail: Record<string, unknown> = {}): AvatarGateError {
  return new AvatarGateError('avatar_cannot_settle', `The avatar can't settle this: ${reason}.`, {
    reason,
    ...detail
  })
}

/**
 * Settlement and rules: the avatar's in-host verbs once the gate has passed them, and your
 * `avatar.answer|reopen|ruleConfirm|ruleRemove`. Holds are released only through the hold port.
 */
export class AvatarSettlement implements AvatarInHostPort {
  private readonly now: () => number

  constructor(private readonly deps: AvatarSettlementDeps) {
    this.now = deps.now ?? Date.now
  }

  ruleForRemoval(ruleId: string): AvatarRule | null {
    return this.deps.stores.rules.get(ruleId)
  }

  itemForSettle(itemId: string): InboxItem | null {
    return this.deps.stores.inbox.get(itemId)
  }

  async run(verb: string, args: unknown, context: AvatarInHostContext): Promise<unknown> {
    switch (verb) {
      case 'avatar_settle':
        return this.settle(SettleArgs.parse(args))
      case 'avatar_pass': {
        if (this.deps.pass === undefined) {
          throw new AvatarGateError(
            'avatar_verb_refused',
            'The inbox is not running, so nothing can be passed.'
          )
        }
        return this.deps.pass(PassArgs.parse(args))
      }
      case 'avatar_rule_add':
        return proposeAvatarRule(this.deps.stores, args, context.agentReads?.at(-1))
      case 'avatar_rule_remove':
        return removeAvatarRuleAfterGate(this.deps.stores, args)
      case 'avatar_directive':
        return this.addDirective(DirectiveArgs.parse(args))
      case 'liaison_message': {
        const { workstreamId, text } = LiaisonArgs.parse(args)
        if (this.deps.messageLiaison === undefined) {
          throw new AvatarGateError(
            'avatar_verb_refused',
            "That workstream's liaison isn't running."
          )
        }
        await this.deps.messageLiaison(workstreamId, text)
        return { sent: true }
      }
      default:
        throw new AvatarGateError('avatar_verb_refused', `${verb} is not an in-host verb.`)
    }
  }

  /**
   * Answers an open item under a confirmed rule the avatar cites. Your kinds and floor items are
   * never settled, and a remote item's action is forwarded only for kinds the settle table lists.
   * On a failed action the item stays as it was.
   */
  async settle(args: z.infer<typeof SettleArgs>): Promise<{ item: InboxItem }> {
    const { stores } = this.deps
    const item = stores.inbox.get(args.itemId)
    if (item === null) {
      throw cannotSettle('item-not-found', { itemId: args.itemId })
    }
    const rule = stores.rules.get(args.ruleId)
    if (rule === null) {
      throw cannotSettle('rule-not-found', { ruleId: args.ruleId })
    }
    const refusal = await this.settleRefusalOnHost(rule, item)
    if (refusal !== null) {
      throw cannotSettle(refusal, { itemId: item.id, ruleId: rule.id })
    }
    if (
      !isLocalAvatarHost(item.hostId) &&
      !isForwardedKind(item.kind) &&
      item.kind !== 'failed' &&
      item.kind !== 'finished'
    ) {
      throw cannotSettle('not-forwarded', { itemId: item.id })
    }
    const resolution: NeedsYouResolution = { by: 'rule', ruleId: rule.id, at: this.now() }
    if (!this.claimItem(item.id, ['held', 'batched'], resolution)) {
      throw cannotSettle('item-not-open', { itemId: item.id })
    }
    let actions: string[]
    try {
      actions = await runItemAction(
        (hostId, method, params) => this.deps.rpc.call(hostId, method, params),
        item,
        args.answer,
        'settle'
      )
    } catch (error) {
      this.releaseClaim(item.id, resolution)
      if (error instanceof AvatarItemActionError) {
        throw cannotSettle(error.reason, { itemId: item.id })
      }
      throw error
    }
    const [settled] = stores.inbox.transition([item.id], ANSWERABLE_STATES, (current) => ({
      ...current,
      state: 'settled',
      settledBy: { ruleId: rule.id, actions },
      resolution: current.resolution ?? resolution
    }))
    await this.deps.hold.release([item.id], 'settled')
    getNeedsYouLedger()?.publish(item.id)
    if (stores.inbox.get(item.id) === null) {
      throw cannotSettle('item-not-found', { itemId: item.id })
    }
    stores.log.append({
      kind: 'settled-for-you',
      target: null,
      body: {
        itemId: item.id,
        kind: item.kind,
        title: titleOf(item.title ?? item.originalText),
        ruleId: rule.id,
        actions,
        answer: args.answer
      }
    })
    return { item: settled ?? item }
  }

  /** `settleRefusal`, reading the item's repo and project from its host when a repo or project rule needs them. */
  async settleRefusalOnHost(rule: AvatarRule, item: InboxItem): Promise<string | null> {
    const refusal = settleRefusal(rule, item)
    if (refusal !== 'rule-out-of-scope' || !scopeNeedsItemHost(rule.scope)) {
      return refusal
    }
    let context: AvatarRuleContext
    try {
      context = await resolveInboxItemRuleContext(this.deps.rpc, item)
    } catch {
      return 'rule-scope-unresolved'
    }
    return settleRefusal(rule, item, context)
  }

  private addDirective(args: z.infer<typeof DirectiveArgs>): { directive: AvatarDirective } {
    const until = args.until === undefined ? null : Date.parse(args.until)
    const directive = this.deps.stores.directives.add({
      text: args.text,
      until: until !== null && Number.isFinite(until) ? until : null,
      target: args.target ?? null
    })
    this.deps.stores.log.append({
      kind: 'directive',
      target: directive.target,
      body: { directiveId: directive.id, text: directive.text, until: directive.until }
    })
    return { directive }
  }

  /**
   * Your answer to an item, from the pane or the phone. Runs the kind's action with your caller
   * through `run`; a remote workstream decision, workstream escalation or watcher approval is
   * answered on its source host instead, and this returns `item_answer_on_source`.
   */
  async answer(
    params: { itemId: string } & AvatarItemAnswer,
    run: AvatarItemActionRunner
  ): Promise<{ item: InboxItem }> {
    const { stores } = this.deps
    const item = this.requireItem(params.itemId)
    if (item.kind !== 'reopened' && !ANSWERABLE_STATES.includes(item.state)) {
      throw new AvatarSettlementError('item_state', 'That item is already settled or resolved.', {
        state: item.state
      })
    }
    if (!isLocalAvatarHost(item.hostId) && isSourceOnlyKind(item.kind)) {
      throw new AvatarSettlementError(
        'item_answer_on_source',
        'Answer this on the host it came from.',
        { hostId: item.hostId }
      )
    }
    const answer: AvatarItemAnswer = {
      ...(params.optionId === undefined ? {} : { optionId: params.optionId }),
      ...(params.text === undefined ? {} : { text: params.text })
    }
    const answerableFrom = item.kind === 'reopened' ? [item.state] : ANSWERABLE_STATES
    const claimed: NeedsYouResolution = { by: 'you', reason: 'answered', at: this.now() }
    const ownsClaim = (item.resolution ?? null) === null
    if (
      ownsClaim ? !this.claimItem(item.id, answerableFrom, claimed) : item.resolution?.by !== 'you'
    ) {
      throw new AvatarSettlementError('item_state', 'That item is already settled or resolved.', {
        state: item.state
      })
    }
    let actions: string[]
    try {
      actions = await runItemAction(run, item, answer, 'user')
    } catch (error) {
      if (ownsClaim) {
        this.releaseClaim(item.id, claimed)
      }
      if (error instanceof AvatarItemActionError) {
        throw new AvatarSettlementError('item_state', error.message, { reason: error.reason })
      }
      throw error
    }
    const [resolved] = stores.inbox.transition([item.id], ANSWERABLE_STATES, (current) => ({
      ...current,
      state: 'resolved',
      resolution: current.resolution ?? claimed
    }))
    if (item.state === 'held') {
      await this.deps.hold.release([item.id], 'resolved-elsewhere')
    }
    getNeedsYouLedger()?.publish(item.id)
    if (stores.inbox.get(item.id) === null) {
      throw new AvatarSettlementError('item_not_found', 'The inbox item no longer exists.', {
        itemId: item.id
      })
    }
    stores.log.append({
      kind: 'user-acted',
      target: null,
      body: { itemId: item.id, kind: item.kind, actions, answer }
    })
    this.deps.onResolved?.()
    return { item: resolved ?? item }
  }

  /**
   * Reopens an item the avatar settled: a new `reopened` item carries the original words and the
   * actions taken, and your answer, if any, is logged for the next wake. Nothing is undone and the
   * cited rule stays.
   */
  reopen(params: { itemId: string } & AvatarItemAnswer): { item: InboxItem } {
    const { stores } = this.deps
    const original = this.requireItem(params.itemId)
    if (original.state !== 'settled') {
      throw new AvatarSettlementError(
        'item_state',
        'Only an item the avatar settled can be reopened.',
        {
          state: original.state
        }
      )
    }
    const now = this.now()
    const answered = params.optionId !== undefined || params.text !== undefined
    const reopened = stores.inbox.save({
      id: createTimeOrderedId('itm_', now),
      hostId: AVATAR_LOCAL_HOST_ID,
      remoteItemId: null,
      kind: 'reopened',
      source: {
        kind: 'reopened',
        id: original.id,
        originalHoldKey: original.holdKey,
        ...(original.source.botItemId === undefined
          ? {}
          : { botItemId: original.source.botItemId }),
        ...(original.source.botOrigin === undefined ? {} : { botOrigin: original.source.botOrigin })
      },
      originalText: original.originalText,
      summary: `Settled under rule ${original.settledBy?.ruleId ?? 'unknown'}: ${(original.settledBy?.actions ?? []).join(', ') || 'no action'}`,
      floor: null,
      blocked: false,
      informational: false,
      holdKey: `reopened:${original.id}`,
      directNotice: null,
      deadlineAt: now,
      state: answered ? 'resolved' : 'direct',
      batchId: null,
      ...(original.origin === undefined ? {} : { origin: original.origin }),
      settledBy: original.settledBy,
      createdAt: now,
      updatedAt: now,
      ...(answered ? { resolution: { by: 'you', reason: 'answered', at: now } } : {})
    })
    stores.log.append({
      kind: 'user-acted',
      target: null,
      body: {
        itemId: reopened.id,
        reopenedItemId: original.id,
        ruleId: original.settledBy?.ruleId ?? null,
        ...(answered ? { answer: { optionId: params.optionId, text: params.text } } : {})
      }
    })
    getNeedsYouLedger()?.publish(reopened.id)
    return { item: reopened }
  }

  /**
   * Your confirmation of a proposed rule, optionally narrowing its scope, the kinds it covers, its
   * command pattern or its condition. A command pattern that runs a repo script is stored with that
   * script's digest, read from the rule's repo as it is now.
   */
  async confirmRule(params: {
    ruleId: string
    scope?: RuleScope
    coversKinds?: AvatarCoverableKind[]
    pattern?: ActionRulePattern
    condition?: AvatarRuleCondition
  }): Promise<{ rule: AvatarRule }> {
    const current = this.deps.stores.rules.get(params.ruleId)
    if (current === null || current.state === 'removed') {
      throw new AvatarSettlementError('rule_not_found', `No live rule ${params.ruleId}.`)
    }
    if (params.scope !== undefined && !scopeNarrowsOrEquals(current.scope, params.scope)) {
      throw new AvatarSettlementError('rule_scope', "Confirming may only narrow the rule's scope.")
    }
    const covered = current.coversKinds ?? []
    if (
      current.state === 'proposed' &&
      current.kind === 'judgment' &&
      covered.length > 0 &&
      params.coversKinds === undefined
    ) {
      throw new AvatarSettlementError(
        'rule_scope',
        'Confirm the item kinds explicitly. Reopen the proposal in an up-to-date client.'
      )
    }
    if (
      params.coversKinds !== undefined &&
      !params.coversKinds.every((kind) => covered.includes(kind))
    ) {
      throw new AvatarSettlementError(
        'rule_scope',
        'Confirming may only narrow the kinds the rule covers.'
      )
    }
    const confirmed = confirmedRuleAction(current, params, this.deps.repoPath)
    if (!confirmed.ok) {
      throw new AvatarSettlementError('rule_scope', confirmed.message)
    }
    const { action } = confirmed
    const rule = this.deps.stores.rules.confirm(params.ruleId, {
      ...(params.scope === undefined ? {} : { scope: params.scope }),
      ...(params.coversKinds === undefined
        ? {}
        : { coversKinds: [...new Set(params.coversKinds)] }),
      ...(action === undefined ? {} : { action })
    })
    if (rule === null) {
      throw new AvatarSettlementError('rule_not_found', `No live rule ${params.ruleId}.`)
    }
    return { rule }
  }

  /** Your removal of any rule, narrowing ones included. */
  removeRuleForUser(params: { ruleId: string }): void {
    if (this.deps.stores.rules.remove(params.ruleId) === null) {
      throw new AvatarSettlementError('rule_not_found', `No live rule ${params.ruleId}.`)
    }
  }

  /**
   * Takes an open item before its action runs, so a user answer and an avatar settlement cannot
   * both act on it. The first claim wins; the transition runs in one transaction.
   */
  private claimItem(
    itemId: string,
    from: readonly InboxItemState[],
    resolution: NeedsYouResolution
  ): boolean {
    let won = false
    this.deps.stores.inbox.transition([itemId], from, (current) => {
      if ((current.resolution ?? null) !== null) {
        return current
      }
      won = true
      return { ...current, resolution }
    })
    return won
  }

  /**
   * Gives back a claim whose action failed, so the item can be answered or settled again. Matches
   * the item in any open state because the hold may have delivered it directly meanwhile.
   */
  private releaseClaim(itemId: string, resolution: NeedsYouResolution): void {
    this.deps.stores.inbox.transition([itemId], ANSWERABLE_STATES, (current) =>
      current.resolution?.by === resolution.by && current.resolution.at === resolution.at
        ? { ...current, resolution: null }
        : current
    )
  }

  private requireItem(itemId: string): InboxItem {
    const item = this.deps.stores.inbox.get(itemId)
    if (item === null) {
      throw new AvatarSettlementError('item_not_found', `No item ${itemId}.`)
    }
    return item
  }
}
