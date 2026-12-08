import { z } from 'zod'
import { inboxItemTargetKeys } from '../../shared/avatar/avatar-hold-keys'
import {
  actionRuleVerdict,
  ruleRemovalOutcome,
  type AvatarRuleContext
} from '../../shared/avatar/avatar-rules'
import {
  avatarTargetKey,
  type AvatarTarget,
  type InboxItem,
  type TurnScope
} from '../../shared/avatar/avatar-types'
import type { AvatarRpcVerb, PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'
import { findAvatarVerb } from '../../shared/avatar/avatar-verbs'
import {
  AvatarGateError,
  type AvatarGateErrorCode,
  type AvatarGateResult,
  type AvatarToolCall,
  type AvatarTurnContext
} from './avatar-gate-contract'
import { avatarCheckFacts } from './avatar-check-facts'
import type { AvatarFloorReason } from './avatar-floor-hold'
import {
  agentReadLabel,
  checkCall,
  planAgentMessage,
  planQuestionAnswer,
  runAgentMessage,
  runQuestionAnswer
} from './avatar-gate-agent-verbs'
import { dispatchPlan, recheckAfterApproval } from './avatar-gate-dispatch'
import { OPEN_ITEM_STATES, planRpcCall, type RpcPlan } from './avatar-gate-rpc-plan'
import {
  hostIdFrom,
  type AvatarGateDeps,
  type AvatarGateServices,
  type AvatarHoldCard,
  type CallFrame
} from './avatar-gate-services'
import { findAvatarVerbs } from './avatar-verb-search'
import { AVATAR_LOCAL_HOST_ID, isAvatarNotFoundError } from './avatar-rpc-port'
import { endsAvatarTarget } from './avatar-target-lifecycle'
import {
  AvatarTargetUnresolvedError,
  inboxItemRuleContextFor,
  resolveAvatarTarget,
  startedTarget,
  type ResolvedAvatarTarget
} from './avatar-target-resolution'
import { buildTurnScope, targetInTurnScope, TurnScopeCache } from './avatar-turn-scope'

export {
  AVATAR_GATE_ERROR_CODES,
  AvatarGateError,
  type AvatarGateErrorCode,
  type AvatarGateResult,
  type AvatarHoldPort,
  type AvatarInHostPort,
  type AvatarSessionPort,
  type AvatarToolCall,
  type AvatarTurnContext
} from './avatar-gate-contract'
export type { AvatarGateDeps } from './avatar-gate-services'

const VERBS_FIND_ARGS = z.object({ need: z.string(), limit: z.number().optional() })

/**
 * Decides whether each avatar verb call runs, is refused, or holds for you, then runs it. Checks
 * run in the spec's order (caller, verb, target and action rules, floor, run) and nothing runs
 * before every check passes. Every decision is logged. Every avatar call goes through `invoke`
 * inside main; nothing reaches it over a socket.
 */
export class AvatarGate implements AvatarGateServices {
  private readonly scopes = new TurnScopeCache()

  constructor(readonly deps: AvatarGateDeps) {}

  async invoke(sessionId: string, call: AvatarToolCall): Promise<AvatarGateResult> {
    const turn = this.deps.session.currentTurn()
    const current = this.deps.session.currentSessionId()
    if (current === null || current !== sessionId) {
      throw this.refuse(null, 'caller_not_allowed', 'Only the current avatar session may call.', {
        verb: call.verb
      })
    }
    const verb = findAvatarVerb(call.verb)
    if (verb === undefined) {
      throw this.refuse(null, 'avatar_verb_refused', `${call.verb} is not an avatar verb.`, {
        verb: call.verb
      })
    }
    const hostId = hostIdFrom(call.host)
    const frame: CallFrame = { sessionId, turn, verb, hostId, target: null, dryRun: false }
    if (hostId !== AVATAR_LOCAL_HOST_ID && !this.deps.rpc.isPairedHost(hostId)) {
      throw this.refuse(frame, 'host_not_paired', `${call.host} is not a paired host.`)
    }
    return verb.binding === 'in-host'
      ? this.invokeInHost(frame, call.args)
      : this.invokeRpc(frame, verb, call.args)
  }

  /** Drops the cached scope of a finished turn. */
  endTurn(turnId: string): void {
    this.scopes.end(turnId)
  }

  now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private async invokeRpc(
    frame: CallFrame,
    verb: AvatarRpcVerb,
    rawArgs: unknown
  ): Promise<AvatarGateResult> {
    const prepared = verb.prepare(rawArgs, frame.hostId)
    if (!prepared.ok) {
      throw this.refuse(frame, 'invalid_args', prepared.error.message)
    }
    if (verb.effect === 'read') {
      frame.target = prepared.call.target
      if (prepared.call.refusal !== null) {
        throw this.refuse(frame, 'avatar_verb_refused', prepared.call.refusal)
      }
      return this.runRead(frame, verb, prepared.call, rawArgs)
    }
    const planned = await planRpcCall(this, frame, verb, rawArgs)
    let plan = planned
    if (planned.reasons.length > 0) {
      await this.floor(frame, planned.reasons, planned.card)
      plan = await recheckAfterApproval(this, frame, verb, rawArgs, planned)
    }
    const result = await dispatchPlan(this, frame, plan)
    this.recordMutation(frame, verb, plan, result)
    if (plan.releaseItem !== null) {
      await this.deps.hold.release([plan.releaseItem.id], 'resolved-elsewhere')
    }
    return { result }
  }

  private async invokeInHost(frame: CallFrame, rawArgs: unknown): Promise<AvatarGateResult> {
    const { verb } = frame
    if (verb.name === 'agent.message') {
      return this.invokeAgentMessage(frame, rawArgs)
    }
    if (verb.name === 'question.answer') {
      return this.invokeQuestionAnswer(frame, rawArgs)
    }
    if (frame.hostId !== AVATAR_LOCAL_HOST_ID) {
      throw this.refuse(
        frame,
        'avatar_verb_refused',
        `${verb.name} runs only on the avatar's host.`
      )
    }
    const parsed = verb.args.safeParse(rawArgs)
    if (!parsed.success) {
      throw this.refuse(frame, 'invalid_args', parsed.error.message)
    }
    const args = parsed.data
    if (verb.name === 'verbs.find') {
      const { need, limit } = VERBS_FIND_ARGS.parse(args)
      return { result: { verbs: findAvatarVerbs(need, limit) } }
    }
    if (verb.name === 'avatar.check') {
      return { result: await checkCall(this, frame, args) }
    }
    const reasons: AvatarFloorReason[] = []
    let context: AvatarRuleContext = { workstreamId: null, repoId: null, projectId: null }
    if (verb.name === 'liaison_message') {
      const workstreamId = z.looseObject({ workstreamId: z.string() }).parse(args).workstreamId
      const resolved = await this.resolveTarget(frame, {
        kind: 'workstream',
        id: workstreamId,
        hostId: AVATAR_LOCAL_HOST_ID,
        repoId: null
      })
      frame.target = resolved.target
      context = resolved.context
      const scope = await this.turnScope(frame.turn)
      if (!(scope !== null && targetInTurnScope(scope, resolved))) {
        reasons.push('out-of-scope')
      }
    }
    if (verb.name === 'avatar_rule_remove') {
      const ruleId = z.looseObject({ ruleId: z.string() }).parse(args).ruleId
      const rule = this.deps.inHost.ruleForRemoval(ruleId)
      const outcome =
        rule === null ? 'remove' : ruleRemovalOutcome(rule, frame.turn?.origin ?? 'inbox')
      if (outcome === 'refuse') {
        throw this.refuse(
          frame,
          'avatar_verb_refused',
          'Rules are never removed during an inbox turn.',
          {
            ruleId
          }
        )
      }
      if (outcome === 'hold') {
        reasons.push('rule-removal')
      }
    }
    if (verb.name === 'avatar_settle') {
      const item = this.deps.inHost.itemForSettle(
        z.looseObject({ itemId: z.string() }).parse(args).itemId
      )
      if (item !== null) {
        context = await this.settleItemContext(frame, item)
      }
    }
    this.applyActionRules(frame, context)
    await this.floor(frame, reasons, {
      summary: this.summarize(frame),
      commands: [],
      worktreeId: null
    })
    const result = await this.deps.inHost.run(verb.name, args, {
      sessionId: frame.sessionId,
      turn: frame.turn
    })
    if (verb.name === 'liaison_message') {
      this.deps.stores.log.append({
        kind: 'action',
        target: frame.target,
        body: { verb: verb.name, method: null, host: frame.hostId }
      })
    }
    return { result }
  }

  private async invokeAgentMessage(frame: CallFrame, rawArgs: unknown): Promise<AvatarGateResult> {
    const plan = await planAgentMessage(this, frame, rawArgs)
    this.applyActionRules(frame, { workstreamId: null, repoId: null, projectId: null })
    await this.floor(frame, plan.reasons, plan.card)
    return { result: await runAgentMessage(this, frame, plan) }
  }

  private async invokeQuestionAnswer(
    frame: CallFrame,
    rawArgs: unknown
  ): Promise<AvatarGateResult> {
    const plan = await planQuestionAnswer(this, frame, rawArgs)
    this.applyActionRules(frame, { workstreamId: null, repoId: null, projectId: null })
    await this.floor(frame, plan.reasons, plan.card)
    return { result: await runQuestionAnswer(this, frame, plan) }
  }

  private async runRead(
    frame: CallFrame,
    verb: AvatarRpcVerb,
    call: PreparedAvatarCall,
    rawArgs: unknown
  ): Promise<AvatarGateResult> {
    let result: unknown
    try {
      result = await this.deps.rpc.call(frame.hostId, call.method, call.params)
    } catch (error) {
      if (verb.checkable === true && call.target !== null && isAvatarNotFoundError(error)) {
        this.deps.stores.targets.deactivate(call.target)
      }
      throw error
    }
    if (verb.name === 'agent.read' && frame.turn !== null) {
      const label = agentReadLabel(rawArgs)
      if (label !== null) {
        this.scopes.recordAgentRead(frame.turn.turnId, label)
      }
    }
    if (verb.checkable !== true) {
      return { result }
    }
    const facts = avatarCheckFacts(verb.name, result)
    if (facts === null) {
      return { result }
    }
    const check = this.deps.stores.checks.record({
      sessionId: frame.sessionId,
      turnId: frame.turn?.turnId ?? '',
      verb: verb.name,
      target: call.target,
      facts
    })
    return { result, checkId: check.id }
  }

  async resolveTarget(frame: CallFrame, target: AvatarTarget): Promise<ResolvedAvatarTarget> {
    try {
      return await resolveAvatarTarget(this.deps.rpc, target)
    } catch (error) {
      if (error instanceof AvatarTargetUnresolvedError) {
        throw this.refuse(frame, 'avatar_target_unresolved', error.message, {
          targetKey: avatarTargetKey(target)
        })
      }
      throw error
    }
  }

  private async settleItemContext(frame: CallFrame, item: InboxItem): Promise<AvatarRuleContext> {
    try {
      return await inboxItemRuleContextFor(this.deps.rpc, item, this.deps.stores.rules.listActive())
    } catch {
      const detail = { itemId: item.id }
      throw this.refuse(
        frame,
        'avatar_target_unresolved',
        `Couldn't read ${item.id}'s scope`,
        detail
      )
    }
  }

  applyActionRules(frame: CallFrame, context: AvatarRuleContext): string | null {
    const verdict = actionRuleVerdict(this.deps.stores.rules.listActive(), frame.verb.name, context)
    if (verdict.kind === 'refused') {
      throw this.refuse(frame, 'avatar_rule_refused', 'A rule refuses this.', {
        ruleId: verdict.ruleId
      })
    }
    if (verdict.kind === 'merge-not-allowed') {
      throw this.refuse(frame, 'avatar_merge_not_allowed', 'Merging needs a rule that allows it.')
    }
    return verdict.ruleId
  }

  async turnScope(turn: AvatarTurnContext | null): Promise<TurnScope | null> {
    if (turn === null) {
      return null
    }
    return this.scopes.get(turn, (ctx) =>
      buildTurnScope(ctx, { rpc: this.deps.rpc, hostIds: () => this.deps.hostIds() })
    )
  }

  agentReadTargets(turn: AvatarTurnContext | null): readonly string[] {
    return turn === null ? [] : this.scopes.agentReadTargets(turn.turnId)
  }

  async floor(frame: CallFrame, reasons: AvatarFloorReason[], card: AvatarHoldCard): Promise<void> {
    if (reasons.length === 0) {
      return
    }
    if (frame.dryRun) {
      return
    }
    this.deps.stores.log.append({
      kind: 'held',
      target: frame.target,
      body: { verb: frame.verb.name, host: frame.hostId, reasons }
    })
    const outcome = await this.deps.holdForYou({
      sessionId: frame.sessionId,
      reasons,
      summary: card.summary,
      commands: card.commands,
      prompts: card.prompts ?? [],
      originalText: this.originalTextFor(frame),
      worktreeId: card.worktreeId,
      ...(card.verified === undefined ? {} : { verified: card.verified })
    })
    if (outcome === 'declined') {
      throw this.refuse(frame, 'avatar_floor_declined', 'You declined this.', { reasons })
    }
    if (outcome === 'timed-out') {
      throw this.refuse(frame, 'avatar_floor_timed_out', 'No answer within 600 s.', { reasons })
    }
  }

  private originalTextFor(frame: CallFrame): string | null {
    if (frame.target === null) {
      return null
    }
    const key = avatarTargetKey(frame.target)
    const item = this.deps.stores.inbox
      .listByState(OPEN_ITEM_STATES)
      .find((candidate) => inboxItemTargetKeys(candidate).includes(key))
    return item?.originalText ?? null
  }

  summarize(frame: CallFrame): string {
    const on = frame.target === null ? '' : ` on ${frame.target.kind} ${frame.target.id}`
    const host = frame.hostId === AVATAR_LOCAL_HOST_ID ? '' : ` (host ${frame.hostId})`
    return `${frame.verb.summary}${on}${host}`
  }

  private recordMutation(
    frame: CallFrame,
    verb: AvatarRpcVerb,
    plan: RpcPlan,
    result: unknown
  ): void {
    const { call } = plan
    this.deps.stores.log.append({
      kind: 'action',
      target: frame.target,
      body: {
        verb: verb.name,
        method: call.method,
        host: frame.hostId,
        ...(plan.liftedRuleId === null ? {} : { liftedBy: plan.liftedRuleId })
      }
    })
    const touched =
      (call.startsWork ? startedTarget(verb.name, result, frame.hostId) : null) ?? frame.target
    if (touched === null || touched.kind === 'repo') {
      return
    }
    this.deps.stores.targets.touch(touched)
    if (endsAvatarTarget(call.method, call.params)) {
      this.deps.stores.targets.deactivate(touched)
    }
  }

  refuse(
    frame: CallFrame | null,
    code: AvatarGateErrorCode,
    message: string,
    detail?: Record<string, unknown>
  ): AvatarGateError {
    if (frame?.dryRun !== true) {
      this.deps.stores.log.append({
        kind: 'refused',
        target: frame?.target ?? null,
        body: {
          ...(frame === null ? {} : { verb: frame.verb.name, host: frame.hostId }),
          code,
          message,
          ...detail
        }
      })
    }
    return new AvatarGateError(code, message, detail)
  }
}
