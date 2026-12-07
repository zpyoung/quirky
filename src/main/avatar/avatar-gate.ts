import { z } from 'zod'
import { inboxItemTargetKeys } from '../../shared/avatar/avatar-hold-keys'
import {
  actionRuleVerdict,
  ruleAddsIrreversible,
  ruleRemovalOutcome,
  type AvatarRuleContext
} from '../../shared/avatar/avatar-rules'
import {
  AVATAR_SETTLE_ROUTED_KINDS,
  avatarTargetKey,
  type AvatarTarget,
  type InboxItem,
  type InboxItemState,
  type TurnScope
} from '../../shared/avatar/avatar-types'
import {
  AvatarGateError,
  type AvatarGateErrorCode,
  type AvatarGateResult,
  type AvatarHoldPort,
  type AvatarInHostPort,
  type AvatarSessionPort,
  type AvatarToolCall,
  type AvatarTurnContext
} from './avatar-gate-contract'
import type {
  AvatarRpcVerb,
  AvatarVerb,
  PreparedAvatarCall
} from '../../shared/avatar/avatar-verb-definition'
import { findAvatarVerb } from '../../shared/avatar/avatar-verbs'
import { avatarCheckFacts } from './avatar-check-facts'
import type {
  AvatarFloorCommand,
  AvatarFloorHoldInput,
  AvatarFloorOutcome,
  AvatarFloorReason
} from './avatar-floor-hold'
import {
  AVATAR_LOCAL_HOST_ID,
  AvatarRpcCallError,
  isAvatarNotFoundError,
  type AvatarRpcPort
} from './avatar-rpc-port'
import type { AvatarStores } from './avatar-stores'
import { endsAvatarTarget } from './avatar-target-lifecycle'
import {
  AvatarTargetUnresolvedError,
  folderHasActiveAgent,
  readAvatarTargetState,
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

export type AvatarGateDeps = {
  session: AvatarSessionPort
  stores: AvatarStores
  rpc: AvatarRpcPort
  hold: AvatarHoldPort
  inHost: AvatarInHostPort
  holdForYou(input: AvatarFloorHoldInput): Promise<AvatarFloorOutcome>
  /** True when the method has a destructive spec or an approval category. */
  isDestructive(method: string, params: unknown): boolean
  /** This host first, then every connected paired host. */
  hostIds(): string[]
}

const OPEN_ITEM_STATES: readonly InboxItemState[] = [
  'held',
  'batched',
  'direct',
  'delivered-direct'
]

type CallFrame = {
  sessionId: string
  turn: AvatarTurnContext | null
  verb: AvatarVerb
  hostId: string
  target: AvatarTarget | null
}

function hostIdFrom(host: string | undefined): string {
  if (host === undefined || host === AVATAR_LOCAL_HOST_ID) {
    return AVATAR_LOCAL_HOST_ID
  }
  return host.startsWith('runtime:') ? host : `runtime:${encodeURIComponent(host)}`
}

function settleRouted(item: InboxItem): boolean {
  return AVATAR_SETTLE_ROUTED_KINDS.some((kind) => kind === item.kind)
}

/**
 * Decides whether each avatar verb call runs, is refused, or holds for you, then runs it. Checks
 * run in the spec's order (caller, verb, target and action rules, floor, run) and nothing runs
 * before every check passes. Every decision is logged. Every avatar call goes through `invoke`
 * inside main; nothing reaches it over a socket.
 */
export class AvatarGate {
  private readonly scopes = new TurnScopeCache()

  constructor(private readonly deps: AvatarGateDeps) {}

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
    const frame: CallFrame = { sessionId, turn, verb, hostId, target: null }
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

  private async invokeRpc(
    frame: CallFrame,
    verb: AvatarRpcVerb,
    rawArgs: unknown
  ): Promise<AvatarGateResult> {
    const prepared = verb.prepare(rawArgs, frame.hostId)
    if (!prepared.ok) {
      throw this.refuse(frame, 'invalid_args', prepared.error.message)
    }
    const call = prepared.call
    frame.target = call.target
    if (call.refusal !== null) {
      throw this.refuse(frame, 'avatar_verb_refused', call.refusal)
    }
    if (verb.effect === 'read') {
      return this.runRead(frame, verb, call)
    }
    const resolved = call.target === null ? null : await this.resolveTarget(frame, call.target)
    if (resolved !== null) {
      frame.target = resolved.target
    }
    const context = resolved?.context ?? { workstreamId: null, repoId: null, projectId: null }
    this.applyActionRules(frame, context)
    const scope = await this.turnScope(frame.turn)
    const releaseItem = this.openItemCheck(frame, call, resolved, scope)
    const targetState =
      resolved === null
        ? {}
        : await readAvatarTargetState(this.deps.rpc, verb.name, call.params, resolved)
    const reasons: AvatarFloorReason[] = []
    if (this.deps.isDestructive(verb.method, call.params)) {
      reasons.push('destructive')
    }
    if (
      call.irreversible(targetState) ||
      ruleAddsIrreversible(this.deps.stores.rules.listActive(), verb.name, context)
    ) {
      reasons.push('irreversible')
    }
    if (call.shellCommands.length > 0) {
      reasons.push('runs-command')
    }
    if (call.scopeChange(targetState)) {
      reasons.push('scope-change')
    }
    const outOfScope =
      resolved === null
        ? verb.startsWork === true
        : !(scope !== null && targetInTurnScope(scope, resolved))
    if (outOfScope && !call.stopsWork) {
      reasons.push('out-of-scope')
    }
    if (call.uncapped) {
      reasons.push('uncapped-loop')
    }
    const inboxStartsWork = verb.startsWork === true && (frame.turn?.origin ?? 'inbox') === 'inbox'
    if (inboxStartsWork) {
      reasons.push('inbox-starts-work')
    }
    if (
      verb.name === 'agent.launch' &&
      (await folderHasActiveAgent(this.deps.rpc, frame.hostId, resolved))
    ) {
      reasons.push('busy-folder')
    }
    await this.floor(frame, reasons, {
      summary: this.summarize(frame),
      commands: call.shellCommands.map((command) => ({
        command,
        repo: resolved?.context.repoId ?? null
      })),
      prompts: inboxStartsWork ? call.prompts : [],
      worktreeId: resolved?.worktreeId ?? null
    })
    const result = await this.dispatch(frame, verb.method, call.params)
    this.recordMutation(frame, verb, call.params, result)
    if (releaseItem !== null) {
      await this.deps.hold.release([releaseItem.id], 'resolved-elsewhere')
    }
    return { result }
  }

  private async invokeInHost(frame: CallFrame, rawArgs: unknown): Promise<AvatarGateResult> {
    const { verb } = frame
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

  private async runRead(
    frame: CallFrame,
    verb: AvatarRpcVerb,
    call: PreparedAvatarCall
  ): Promise<AvatarGateResult> {
    let result: unknown
    try {
      result = await this.deps.rpc.call(frame.hostId, verb.method, call.params)
    } catch (error) {
      if (verb.checkable === true && call.target !== null && isAvatarNotFoundError(error)) {
        this.deps.stores.targets.deactivate(call.target)
      }
      throw error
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

  private async resolveTarget(
    frame: CallFrame,
    target: AvatarTarget
  ): Promise<ResolvedAvatarTarget> {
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

  private applyActionRules(frame: CallFrame, context: AvatarRuleContext): void {
    const verdict = actionRuleVerdict(this.deps.stores.rules.listActive(), frame.verb.name, context)
    if (verdict.kind === 'refused') {
      throw this.refuse(frame, 'avatar_rule_refused', 'A rule refuses this.', {
        ruleId: verdict.ruleId
      })
    }
    if (verdict.kind === 'merge-not-allowed') {
      throw this.refuse(frame, 'avatar_merge_not_allowed', 'Merging needs a rule that allows it.')
    }
  }

  private async turnScope(turn: AvatarTurnContext | null): Promise<TurnScope | null> {
    if (turn === null) {
      return null
    }
    return this.scopes.get(turn, (ctx) =>
      buildTurnScope(ctx, { rpc: this.deps.rpc, hostIds: () => this.deps.hostIds() })
    )
  }

  /**
   * An open item on the target routes an inbox turn's mutation through `avatar_settle`; on your
   * turn, a call on a target your message names goes ahead and releases the item afterwards.
   */
  private openItemCheck(
    frame: CallFrame,
    call: PreparedAvatarCall,
    resolved: ResolvedAvatarTarget | null,
    scope: TurnScope | null
  ): InboxItem | null {
    if (resolved === null) {
      return null
    }
    const key = avatarTargetKey(resolved.target)
    const item = this.deps.stores.inbox
      .listByState(OPEN_ITEM_STATES)
      .find((candidate) => settleRouted(candidate) && inboxItemTargetKeys(candidate).includes(key))
    if (item === undefined) {
      return null
    }
    const origin = frame.turn?.origin ?? 'inbox'
    if (origin === 'inbox') {
      if (call.stopsWork) {
        return null
      }
      throw this.refuse(
        frame,
        'avatar_use_settle',
        'This target has an open item; settle it instead.',
        {
          itemId: item.id
        }
      )
    }
    return scope !== null && targetInTurnScope(scope, resolved) ? item : null
  }

  private async floor(
    frame: CallFrame,
    reasons: AvatarFloorReason[],
    card: {
      summary: string
      commands: AvatarFloorCommand[]
      prompts?: string[]
      worktreeId: string | null
    }
  ): Promise<void> {
    if (reasons.length === 0) {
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
      worktreeId: card.worktreeId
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

  private summarize(frame: CallFrame): string {
    const on = frame.target === null ? '' : ` on ${frame.target.kind} ${frame.target.id}`
    const host = frame.hostId === AVATAR_LOCAL_HOST_ID ? '' : ` (host ${frame.hostId})`
    return `${frame.verb.summary}${on}${host}`
  }

  private async dispatch(frame: CallFrame, method: string, params: unknown): Promise<unknown> {
    try {
      return await this.deps.rpc.call(frame.hostId, method, params)
    } catch (error) {
      if (error instanceof AvatarRpcCallError) {
        this.deps.stores.log.append({
          kind: 'action',
          target: frame.target,
          body: { verb: frame.verb.name, method, host: frame.hostId, failed: error.code }
        })
      }
      throw error
    }
  }

  private recordMutation(
    frame: CallFrame,
    verb: AvatarRpcVerb,
    params: unknown,
    result: unknown
  ): void {
    this.deps.stores.log.append({
      kind: 'action',
      target: frame.target,
      body: { verb: verb.name, method: verb.method, host: frame.hostId }
    })
    const touched =
      (verb.startsWork === true ? startedTarget(verb.name, result, frame.hostId) : null) ??
      frame.target
    if (touched === null || touched.kind === 'repo') {
      return
    }
    this.deps.stores.targets.touch(touched)
    if (endsAvatarTarget(verb.method, params)) {
      this.deps.stores.targets.deactivate(touched)
    }
  }

  private refuse(
    frame: CallFrame | null,
    code: AvatarGateErrorCode,
    message: string,
    detail?: Record<string, unknown>
  ): AvatarGateError {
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
    return new AvatarGateError(code, message, detail)
  }
}
