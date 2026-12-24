import { z } from 'zod'
import {
  AgentTargetSchema,
  QuestionSourceSchema,
  type AgentTarget
} from '../../shared/avatar/avatar-agent-contract'
import { ruleRemovalOutcome, type AvatarRuleContext } from '../../shared/avatar/avatar-rules'
import type { InboxItem } from '../../shared/avatar/avatar-types'
import { AvatarAnswerArgs } from '../../shared/avatar/avatar-verb-arg-schemas'
import { agentWorktreeId, chatWorktree } from './avatar-agent-location'
import { avatarAgentLabel } from './avatar-agent-label'
import { AvatarAgentMessenger, requireAgentCapability } from './avatar-agent-message'
import type { AvatarFloorReason } from './avatar-floor-hold'
import { AvatarGateError, type AvatarGateResult } from './avatar-gate-contract'
import {
  isCallFrameCurrent,
  type AvatarGateServices,
  type AvatarHoldCard,
  type CallFrame
} from './avatar-gate-services'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError, isAvatarNotFoundError } from './avatar-rpc-port'
import { inboxItemRuleContextFor, resolveAvatarTarget } from './avatar-target-resolution'
import { askAnswerDetails } from './avatar-item-actions'
import { userSuppliedReply, wakeCoversTarget, wakeScopeCoversTarget } from './avatar-user-request'

const MESSAGE_ARGS = z.object({ target: AgentTargetSchema, text: z.string() })
const ANSWER_ARGS = z.object({
  source: QuestionSourceSchema,
  answer: AvatarAnswerArgs,
  ruleId: z.string().optional()
})

/** What an in-host agent verb would do: the reasons it holds, and the card it would show. */
export type InHostPlan = { reasons: AvatarFloorReason[]; card: AvatarHoldCard; ruleId?: string }

function describeAgent(target: AgentTarget): string {
  switch (target.kind) {
    case 'chat':
      return 'the chat agent'
    case 'terminal':
      return 'the terminal agent'
    case 'worker':
      return 'the worker'
  }
}

async function withCapability(
  svc: AvatarGateServices,
  frame: CallFrame,
  check: () => Promise<void>
): Promise<void> {
  try {
    await check()
  } catch (error) {
    throw error instanceof AvatarGateError
      ? svc.refuse(frame, error.code, error.message, error.detail)
      : error
  }
}

function messenger(svc: AvatarGateServices): AvatarAgentMessenger {
  return new AvatarAgentMessenger({
    rpc: svc.deps.rpc,
    agent: svc.deps.agent,
    now: () => svc.now()
  })
}

export async function planAgentMessage(
  svc: AvatarGateServices,
  frame: CallFrame,
  rawArgs: unknown
): Promise<InHostPlan & { target: AgentTarget; text: string }> {
  const parsed = MESSAGE_ARGS.safeParse(rawArgs)
  if (!parsed.success) {
    throw svc.refuse(frame, 'invalid_args', parsed.error.message)
  }
  const { target, text } = parsed.data
  await withCapability(svc, frame, () => requireAgentCapability(svc.deps.rpc, frame.hostId))
  const ruleId = svc.applyActionRules(frame, NO_RULE_CONTEXT)
  const talking = await messenger(svc).userTalking(frame.hostId, target)
  const relayed = frame.bot === undefined && userSuppliedReply(frame.turn, text)
  const reasons: AvatarFloorReason[] =
    talking && ruleId === null && !relayed ? ['user-talking'] : []
  if (frame.bot === undefined && frame.turn?.origin !== 'user') {
    const worktreeId = await agentWorktreeId(svc.deps.rpc, frame.hostId, target)
    let covered = false
    if (worktreeId !== null) {
      try {
        const resolved = await resolveAvatarTarget(svc.deps.rpc, {
          kind: 'worktree',
          id: worktreeId,
          hostId: frame.hostId,
          repoId: null
        })
        covered =
          ruleId !== null
            ? await wakeCoversTarget(frame.turn, svc.deps.rpc, resolved, 'agent.message')
            : await wakeScopeCoversTarget(frame.turn, svc.deps.rpc, resolved)
      } catch {
        covered = false
      }
    }
    if (!covered) {
      reasons.push('out-of-scope')
    }
  }
  return {
    target,
    text,
    reasons,
    ...(ruleId === null ? {} : { ruleId }),
    card: {
      summary: `Send to ${reasons.length > 0 ? await avatarAgentLabel(svc.deps.rpc, frame.hostId, target) : describeAgent(target)}`,
      commands: [],
      prompts: [text],
      worktreeId: null
    }
  }
}

const STALE_TERMINAL = 'terminal_handle_stale'

function isAgentGoneError(error: unknown): boolean {
  return (
    isAvatarNotFoundError(error) ||
    (error instanceof AvatarRpcCallError &&
      (error.code === STALE_TERMINAL || error.message.includes(STALE_TERMINAL)))
  )
}

/** A wake can hold a send for a minute; once the owner stops the turn, nothing is sent. */
function assertMessageStillWanted(svc: AvatarGateServices, frame: CallFrame): void {
  if (!isCallFrameCurrent(svc, frame)) {
    throw new AvatarGateError('avatar_floor_cancelled', 'You stopped this, so nothing was sent.')
  }
}

export async function runAgentMessage(
  svc: AvatarGateServices,
  frame: CallFrame,
  plan: { target: AgentTarget; text: string }
): Promise<unknown> {
  const workspace =
    frame.bot === undefined && plan.target.kind === 'chat'
      ? await chatWorktree(svc.deps.rpc, frame.hostId, plan.target.sessionId)
      : null
  try {
    await messenger(svc).send(frame.hostId, plan.target, plan.text, undefined, {
      assertStillWanted: () => assertMessageStillWanted(svc, frame)
    })
  } catch (error) {
    if (error instanceof AvatarGateError) {
      throw svc.refuse(frame, error.code, error.message, error.detail)
    }
    if (isAgentGoneError(error)) {
      throw svc.refuse(
        frame,
        'avatar_state_changed',
        `${describeAgent(plan.target)} stopped running, so the message wasn't delivered.`
      )
    }
    throw error
  }
  if (workspace !== null) {
    svc.deps.stores.targets.touch({
      kind: 'worktree',
      id: workspace.worktreeId,
      hostId: frame.hostId,
      repoId: null
    })
  }
  svc.deps.stores.log.append({
    kind: 'action',
    target: null,
    body: {
      verb: 'agent.message',
      method: null,
      host: frame.hostId,
      agent: describeAgent(plan.target)
    }
  })
  return { sent: true }
}

export async function planQuestionAnswer(
  svc: AvatarGateServices,
  frame: CallFrame,
  rawArgs: unknown
): Promise<InHostPlan & { call: z.infer<typeof ANSWER_ARGS>; ruleCovers: boolean }> {
  const parsed = ANSWER_ARGS.safeParse(rawArgs)
  if (!parsed.success) {
    throw svc.refuse(frame, 'invalid_args', parsed.error.message)
  }
  const call = parsed.data
  const { questions } = svc.deps
  const unanswerable = questions.unanswerable(call.source, call.answer)
  if (unanswerable !== null) {
    throw svc.refuse(frame, 'avatar_verb_refused', unanswerable)
  }
  if (call.source.kind === 'agent-question') {
    await withCapability(svc, frame, () => requireAgentCapability(svc.deps.rpc, frame.hostId))
  }
  svc.applyActionRules(frame, NO_RULE_CONTEXT)
  const refusal = await questions.ruleRefusal(call, frame.hostId)
  const relayed =
    frame.bot === undefined &&
    call.answer.optionId === undefined &&
    refusal !== null &&
    questions.claimUserReply(
      frame.turn,
      call.source,
      frame.hostId,
      call.answer.text ?? '',
      frame.dryRun
    )
  const item = questions.itemOf(call.source)
  return {
    call,
    ruleCovers: refusal === null,
    ...(refusal === null && call.ruleId !== undefined ? { ruleId: call.ruleId } : {}),
    reasons: refusal === null || relayed ? [] : ['no-rule'],
    card: {
      summary:
        item === null
          ? `Answer ${call.source.kind} ${JSON.stringify(call.source)}`
          : `Answer: ${item.title ?? item.originalText.split('\n')[0]}`,
      commands: [],
      prompts:
        call.answer.answers === undefined && call.answer.text !== undefined
          ? [call.answer.text]
          : [],
      ...(call.answer.answers === undefined
        ? choiceDetails(item, call.answer.optionId)
        : {
            actionDetails: await askAnswerDetails(
              (hostId, method, params) => svc.deps.rpc.call(hostId, method, params),
              item,
              call.answer
            )
          }),
      worktreeId: null
    }
  }
}

function choiceDetails(
  item: InboxItem | null,
  optionId: string | undefined
): { actionDetails?: string[] } {
  if (optionId === undefined) {
    return {}
  }
  const label = item?.answerOptions?.find((option) => option.id === optionId)?.label
  return {
    actionDetails: [`It would pick: ${label === undefined ? optionId : `${label} (${optionId})`}`]
  }
}

export async function runQuestionAnswer(
  svc: AvatarGateServices,
  frame: CallFrame,
  plan: { call: z.infer<typeof ANSWER_ARGS>; ruleCovers: boolean }
): Promise<unknown> {
  try {
    const result = await svc.deps.questions.answer(plan.call, frame.hostId, plan.ruleCovers)
    svc.deps.stores.log.append({
      kind: 'action',
      target: null,
      body: {
        verb: 'question.answer',
        method: null,
        host: frame.hostId,
        source: plan.call.source.kind
      }
    })
    return result
  } catch (error) {
    if (error instanceof AvatarGateError) {
      throw svc.refuse(frame, error.code, error.message, error.detail)
    }
    throw error
  }
}

const NO_RULE_CONTEXT: AvatarRuleContext = { workstreamId: null, repoId: null, projectId: null }

/**
 * Validates the args of an in-host verb that runs only on the avatar's own host, refusing a
 * paired host or malformed args as the gate does.
 */
export function parseLocalInHostArgs(
  svc: AvatarGateServices,
  frame: CallFrame,
  rawArgs: unknown
): unknown {
  if (frame.hostId !== AVATAR_LOCAL_HOST_ID) {
    throw svc.refuse(
      frame,
      'avatar_verb_refused',
      `${frame.verb.name} runs only on the avatar's host.`
    )
  }
  const parsed = frame.verb.args.safeParse(rawArgs)
  if (!parsed.success) {
    throw svc.refuse(frame, 'invalid_args', parsed.error.message)
  }
  return parsed.data
}

async function settleItemContext(
  svc: AvatarGateServices,
  frame: CallFrame,
  item: InboxItem
): Promise<AvatarRuleContext> {
  try {
    return await inboxItemRuleContextFor(svc.deps.rpc, item, svc.deps.stores.rules.listActive())
  } catch {
    throw svc.refuse(frame, 'avatar_target_unresolved', `Couldn't read ${item.id}'s scope`, {
      itemId: item.id
    })
  }
}

/**
 * What an in-host verb with `parseLocalInHostArgs`-checked args would do: refuses a call a rule
 * or the turn forbids, and lists the floor reasons that hold the rest. Reads and runs nothing.
 */
export async function planInHostVerb(
  svc: AvatarGateServices,
  frame: CallFrame,
  args: unknown
): Promise<InHostPlan> {
  const { verb } = frame
  const reasons: AvatarFloorReason[] = []
  let context = NO_RULE_CONTEXT
  if (verb.name === 'avatar_rule_remove') {
    const { ruleId } = z.looseObject({ ruleId: z.string() }).parse(args)
    const rule = svc.deps.inHost.ruleForRemoval(ruleId)
    const outcome =
      rule === null ? 'remove' : ruleRemovalOutcome(rule, frame.turn?.origin ?? 'inbox')
    if (outcome === 'refuse') {
      throw svc.refuse(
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
    const { itemId } = z.looseObject({ itemId: z.string() }).parse(args)
    const item = svc.deps.inHost.itemForSettle(itemId)
    if (item !== null) {
      context = await settleItemContext(svc, frame, item)
    }
  }
  const ruleId = svc.applyActionRules(frame, context)
  return {
    reasons,
    card: { summary: svc.summarize(frame), commands: [], worktreeId: null },
    ...(ruleId === null ? {} : { ruleId })
  }
}

export async function invokeAgentMessage(
  svc: AvatarGateServices,
  frame: CallFrame,
  rawArgs: unknown
): Promise<AvatarGateResult> {
  const plan = await planAgentMessage(svc, frame, rawArgs)
  await svc.floor(frame, plan.reasons, plan.card)
  return { result: await runAgentMessage(svc, frame, plan) }
}

export async function invokeQuestionAnswer(
  svc: AvatarGateServices,
  frame: CallFrame,
  rawArgs: unknown
): Promise<AvatarGateResult> {
  const plan = await planQuestionAnswer(svc, frame, rawArgs)
  await svc.floor(frame, plan.reasons, plan.card)
  return { result: await runQuestionAnswer(svc, frame, plan) }
}
