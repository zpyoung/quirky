import { z } from 'zod'
import { inboxItemTargetKeys } from '../../shared/avatar/avatar-hold-keys'
import { actionRuleVerdict, type AvatarRuleContext } from '../../shared/avatar/avatar-rules'
import {
  avatarTargetKey,
  type AvatarTarget,
  type TurnScope
} from '../../shared/avatar/avatar-types'
import type { AvatarRpcVerb, PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'
import { findAvatarVerb } from '../../shared/avatar/avatar-verbs'
import { AVATAR_BOT_VERBS } from '../../shared/avatar/avatar-bot-verbs'
import { findBotVerb } from '../../shared/bots/bot-verbs'
import type { BotSessionRole } from '../../shared/bots/bot-types'
import { runAsBotSession, type GateBotPort } from './avatar-gate-bots'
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
  parseLocalInHostArgs,
  planAgentMessage,
  planInHostVerb,
  planQuestionAnswer,
  runAgentMessage,
  runQuestionAnswer
} from './avatar-gate-agent-verbs'
import { assertBotStillAuthorized, invokeBotInHost } from './avatar-gate-bot-verbs'
import {
  OUTSIDER_REFUSED_PR_VERBS,
  invokePRMerge,
  invokeSessionMessage
} from './avatar-gate-pr-verbs'
import { checkCall } from './avatar-gate-check'
import { bindBotWorkerLaunch, dispatchPlan, recheckAfterApproval } from './avatar-gate-dispatch'
import { boundBotWorkerLaunchProof } from '../bots/bot-worker-launch-proof'
import { OPEN_ITEM_STATES, planRpcCall, type RpcPlan } from './avatar-gate-rpc-plan'
import { isReadOnlyPluginAction } from './avatar-plugin-read-action'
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
  resolveAvatarTarget,
  startedTarget,
  type ResolvedAvatarTarget
} from './avatar-target-resolution'
import { agentReadLabel, buildTurnScope, TurnScopeCache } from './avatar-turn-scope'
import { avatarHoldSummary } from './avatar-target-label'

export {
  AVATAR_GATE_ERROR_CODES,
  AvatarGateError,
  type AvatarGateErrorCode,
  type AvatarGateResult,
  type AvatarHoldPort,
  type AvatarInHostContext,
  type AvatarInHostPort,
  type AvatarSessionPort,
  type AvatarToolCall,
  type AvatarTurnContext
} from './avatar-gate-contract'
export type { AvatarGateDeps } from './avatar-gate-services'

const VERBS_FIND_ARGS = z.object({ need: z.string(), limit: z.number().optional() })
const AVATAR_BOT_VERB_NAMES: ReadonlySet<string> = new Set(
  AVATAR_BOT_VERBS.map((verb) => verb.name)
)
const NO_RULE_CONTEXT: AvatarRuleContext = { workstreamId: null, repoId: null, projectId: null }

/**
 * Decides whether each avatar verb call runs, is refused, or holds for you, then runs it. Checks
 * run in the spec's order (caller, verb, target and action rules, floor, run) and nothing runs
 * before every check passes. Every decision is logged. Every avatar call goes through `invoke`
 * inside main; nothing reaches it over a socket.
 */
export class AvatarGate implements AvatarGateServices {
  private readonly scopes = new TurnScopeCache()
  private readonly targetLabels = new Map<string, string>()

  constructor(readonly deps: AvatarGateDeps) {}

  async invoke(sessionId: string, call: AvatarToolCall): Promise<AvatarGateResult> {
    if (this.deps.bots !== undefined) {
      return this.invokeBot(sessionId, call)
    }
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

  /**
   * A bot session's call: the caller must be a registered bot session of a runnable bot, and the
   * verb must be in the bot catalog. RPC verbs then take the avatar's checks with the bot's rule
   * scope and floor; `bot_*` verbs run against the bot's own items, waits and memory.
   */
  private async invokeBot(sessionId: string, call: AvatarToolCall): Promise<AvatarGateResult> {
    const bots = this.deps.bots
    const role = bots?.roleOf(sessionId) ?? null
    if (bots === undefined || role === null) {
      throw this.refuse(null, 'caller_not_allowed', 'Only a running bot session may call.', {
        verb: call.verb
      })
    }
    return runAsBotSession(sessionId, () => this.invokeAsBot(bots, sessionId, role, call))
  }

  private async invokeAsBot(
    bots: GateBotPort,
    sessionId: string,
    role: BotSessionRole,
    call: AvatarToolCall
  ): Promise<AvatarGateResult> {
    const verb = findBotVerb(call.verb)
    if (verb === undefined) {
      const hint =
        call.verb === 'hostedReview.merge'
          ? ' Merge with bot_pr_merge, naming the head commit you checked.'
          : ''
      throw this.refuse(null, 'avatar_verb_refused', `${call.verb} is not a bot verb.${hint}`, {
        verb: call.verb,
        bot: role.botId
      })
    }
    const hostId = hostIdFrom(call.host)
    const frame: CallFrame = {
      sessionId,
      turn: null,
      verb,
      hostId,
      target: null,
      dryRun: false,
      bot: role
    }
    if (!bots.isRunnable(role.botId)) {
      throw this.refuse(frame, 'avatar_verb_refused', 'This bot is paused, so nothing runs for it.')
    }
    if (role.origin === 'outsider' && verb.binding === 'rpc' && verb.effect === 'read') {
      throw this.refuse(frame, 'avatar_verb_refused', 'Outsider chats cannot read workspace data.')
    }
    if (role.origin === 'outsider' && OUTSIDER_REFUSED_PR_VERBS.has(verb.name)) {
      throw this.refuse(
        frame,
        'avatar_verb_refused',
        'Outsider chats cannot read or message sessions.'
      )
    }
    if (hostId !== AVATAR_LOCAL_HOST_ID && !this.deps.rpc.isPairedHost(hostId)) {
      throw this.refuse(frame, 'host_not_paired', `${call.host} is not a paired host.`)
    }
    if (verb.binding === 'rpc') {
      return this.invokeRpc(frame, verb, call.args)
    }
    if (verb.name === 'bot_session_message') {
      return invokeSessionMessage(this, bots, frame, role, call.args)
    }
    if (verb.name === 'bot_pr_merge') {
      return invokePRMerge(this, bots, frame, role, call.args)
    }
    return invokeBotInHost(this, bots, frame, role, call.args)
  }

  /** Drops the cached scope of a finished turn. */
  endTurn(turnId: string): void {
    this.scopes.end(turnId)
    this.targetLabels.clear()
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
      return this.runRead(frame, verb, prepared.call)
    }
    const planned = await planRpcCall(this, frame, verb, rawArgs)
    if (frame.bot === undefined && isReadOnlyPluginAction(planned.call)) {
      return this.runRead(frame, verb, planned.call)
    }
    let plan = planned
    if (planned.reasons.length > 0) {
      await this.floor(frame, planned.reasons, planned.card)
      plan = await recheckAfterApproval(this, frame, verb, rawArgs, planned)
    }
    assertBotStillAuthorized(this, frame)
    const sent = bindBotWorkerLaunch(frame, plan)
    const result = await dispatchPlan(this, frame, sent.plan)
    this.recordMutation(frame, verb, plan, result, boundBotWorkerLaunchProof(sent.binding, result))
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
    const args = parseLocalInHostArgs(this, frame, rawArgs)
    if (AVATAR_BOT_VERB_NAMES.has(verb.name)) {
      return this.invokeAvatarBotVerb(frame, args)
    }
    if (verb.name === 'verbs.find') {
      const { need, limit } = VERBS_FIND_ARGS.parse(args)
      return { result: { verbs: findAvatarVerbs(need, limit) } }
    }
    if (verb.name === 'avatar.check') {
      return { result: await checkCall(this, frame, args) }
    }
    const plan = await planInHostVerb(this, frame, args)
    await this.floor(frame, plan.reasons, plan.card)
    const result = await this.deps.inHost.run(verb.name, args, {
      sessionId: frame.sessionId,
      turn: frame.turn,
      agentReads: this.agentReadTargets(frame.turn)
    })
    return { result }
  }

  private async invokeAvatarBotVerb(frame: CallFrame, args: unknown): Promise<AvatarGateResult> {
    const port = this.deps.botVerbs
    if (port === undefined) {
      throw this.refuse(frame, 'avatar_verb_refused', 'Bots are not available on this host.')
    }
    if (frame.verb.effect === 'mutate') {
      this.applyActionRules(frame, NO_RULE_CONTEXT)
    }
    const result = await port.run(frame.verb.name, args, {
      sessionId: frame.sessionId,
      turn: frame.turn
    })
    if (frame.verb.effect === 'mutate') {
      this.deps.stores.log.append({
        kind: 'action',
        target: null,
        body: { verb: frame.verb.name, method: null, host: frame.hostId }
      })
    }
    return { result }
  }

  private async invokeAgentMessage(frame: CallFrame, rawArgs: unknown): Promise<AvatarGateResult> {
    const plan = await planAgentMessage(this, frame, rawArgs)
    await this.floor(frame, plan.reasons, plan.card)
    return { result: await runAgentMessage(this, frame, plan) }
  }

  private async invokeQuestionAnswer(
    frame: CallFrame,
    rawArgs: unknown
  ): Promise<AvatarGateResult> {
    const plan = await planQuestionAnswer(this, frame, rawArgs)
    await this.floor(frame, plan.reasons, plan.card)
    return { result: await runQuestionAnswer(this, frame, plan) }
  }

  private async runRead(
    frame: CallFrame,
    verb: AvatarRpcVerb,
    call: PreparedAvatarCall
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
    const readLabel = agentReadLabel(call.method, call.params)
    if (readLabel !== null && frame.turn !== null) {
      this.scopes.recordAgentRead(frame.turn.turnId, readLabel)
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

  applyActionRules(
    frame: CallFrame,
    context: AvatarRuleContext,
    requestedByUser = false
  ): string | null {
    const verdict = actionRuleVerdict(
      this.deps.stores.rules.listActive(),
      frame.verb.name,
      context,
      frame.bot === undefined && requestedByUser
    )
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
      buildTurnScope(ctx, {
        rpc: this.deps.rpc,
        hostIds: () => this.deps.hostIds(),
        onTargetLabel: (target, label) => this.targetLabels.set(avatarTargetKey(target), label)
      })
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
    assertBotStillAuthorized(this, frame)
    this.deps.stores.log.append({
      kind: 'held',
      target: frame.target,
      body: {
        verb: frame.verb.name,
        host: frame.hostId,
        reasons,
        ...(frame.bot === undefined ? {} : { bot: frame.bot.botId })
      }
    })
    const summary = await avatarHoldSummary(this, frame, card, this.targetLabels)
    const outcome = await this.deps.holdForYou({
      sessionId: frame.sessionId,
      reasons,
      summary,
      commands: card.commands,
      prompts: card.prompts ?? [],
      originalText:
        frame.bot?.origin === 'outsider' ? frame.bot.outsider.text : this.originalTextFor(frame),
      ...(frame.bot?.origin === 'outsider' ? { outsiderSender: frame.bot.outsider.sender } : {}),
      ...(card.actionDetails === undefined ? {} : { actionDetails: card.actionDetails }),
      worktreeId: card.worktreeId,
      ...(card.verified === undefined ? {} : { verified: card.verified }),
      ...(frame.bot === undefined
        ? {}
        : { botName: this.deps.bots?.botName(frame.bot.botId) ?? 'A bot' })
    })
    if (outcome === 'declined') {
      throw this.refuse(frame, 'avatar_floor_declined', 'You declined this.', { reasons })
    }
    if (outcome === 'cancelled') {
      throw this.refuse(
        frame,
        'avatar_floor_cancelled',
        'The confirmation was cancelled without an answer. The action did not run.',
        { reasons }
      )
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
    const bot =
      frame.bot === undefined ? '' : `${this.deps.bots?.botName(frame.bot.botId) ?? 'A bot'}: `
    const label =
      frame.target === null ? null : this.targetLabels.get(avatarTargetKey(frame.target))
    const on =
      frame.target === null ? '' : ` on ${label ?? `${frame.target.kind} ${frame.target.id}`}`
    const host = frame.hostId === AVATAR_LOCAL_HOST_ID ? '' : ` (host ${frame.hostId})`
    return `${bot}${frame.verb.summary}${on}${host}`
  }

  private recordMutation(
    frame: CallFrame,
    verb: AvatarRpcVerb,
    plan: RpcPlan,
    result: unknown,
    launchProof: string | null
  ): void {
    const { call } = plan
    this.deps.stores.log.append({
      kind: 'action',
      target: frame.target,
      body: {
        verb: verb.name,
        method: call.method,
        host: frame.hostId,
        ...(plan.liftedRuleId === null ? {} : { liftedBy: plan.liftedRuleId }),
        ...(frame.bot === undefined ? {} : { bot: frame.bot.botId })
      }
    })
    if (
      frame.bot !== undefined &&
      frame.hostId !== AVATAR_LOCAL_HOST_ID &&
      verb.name === 'agent.launch'
    ) {
      this.deps.bots?.recordWorker?.(
        frame.sessionId,
        frame.hostId,
        call.params,
        result,
        launchProof
      )
    }
    const touched =
      (call.startsWork ? startedTarget(verb.name, result, frame.hostId) : null) ?? frame.target
    if (touched === null || touched.kind === 'repo') {
      return
    }
    if (frame.bot !== undefined) {
      // starting work on your worktree grants no rights there; only what the bot created is its own
      const created = call.startsWork ? startedTarget(verb.name, result, frame.hostId) : null
      if (created !== null) {
        this.deps.bots?.touchTarget(frame.bot.botId, created)
      }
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
          ...(frame?.bot === undefined ? {} : { bot: frame.bot.botId }),
          code,
          message,
          ...detail
        }
      })
    }
    return new AvatarGateError(code, message, detail)
  }
}
