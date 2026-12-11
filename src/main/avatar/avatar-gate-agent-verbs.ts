import { z } from 'zod'
import {
  AgentTargetSchema,
  QuestionSourceSchema,
  type AgentTarget
} from '../../shared/avatar/avatar-agent-contract'
import { ruleRemovalOutcome, type AvatarRuleContext } from '../../shared/avatar/avatar-rules'
import type { InboxItem } from '../../shared/avatar/avatar-types'
import { AvatarLiaisonMessageArgs } from '../../shared/rpc-contract/avatar-agent-params'
import { AvatarAgentMessenger, requireAgentCapability } from './avatar-agent-message'
import type { AvatarFloorReason } from './avatar-floor-hold'
import { AvatarGateError } from './avatar-gate-contract'
import type { AvatarGateServices, AvatarHoldCard, CallFrame } from './avatar-gate-services'
import { mintAvatarOperationId } from './avatar-host-turns'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError, isAvatarNotFoundError } from './avatar-rpc-port'
import { inboxItemRuleContextFor } from './avatar-target-resolution'
import { targetInTurnScope } from './avatar-turn-scope'

const MESSAGE_ARGS = z.object({ target: AgentTargetSchema, text: z.string() })
const ANSWER_ARGS = z.object({
  source: QuestionSourceSchema,
  answer: z.object({ optionId: z.string().optional(), text: z.string().optional() }),
  ruleId: z.string().optional()
})

/** What an in-host agent verb would do: the reasons it holds, and the card it would show. */
export type InHostPlan = { reasons: AvatarFloorReason[]; card: AvatarHoldCard; ruleId?: string }

function describeAgent(target: AgentTarget): string {
  switch (target.kind) {
    case 'chat':
      return `chat ${target.sessionId}`
    case 'terminal':
      return `terminal ${target.handle}`
    case 'worker':
      return `worker ${target.workerId} of run ${target.runId}`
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
  const talking = await messenger(svc).userTalking(frame.hostId, target)
  return {
    target,
    text,
    reasons: talking ? ['user-talking'] : [],
    card: {
      summary: `Send to ${describeAgent(target)}`,
      commands: [],
      prompts: [text],
      worktreeId: null
    }
  }
}

const STALE_TERMINAL = 'terminal_handle_stale'

function isRemoteChatGoneError(error: unknown): boolean {
  if (!(error instanceof AvatarRpcCallError)) {
    return false
  }
  const reason =
    error.code === 'conflict' &&
    typeof error.data === 'object' &&
    error.data !== null &&
    'reason' in error.data
      ? error.data.reason
      : error.code
  return (
    reason === 'avatar_state_changed' ||
    (reason === 'avatar_verb_refused' && error.message === "That chat isn't running.")
  )
}

function isAgentGoneError(error: unknown): boolean {
  return (
    isAvatarNotFoundError(error) ||
    (error instanceof AvatarRpcCallError &&
      (error.code === STALE_TERMINAL || error.message.includes(STALE_TERMINAL)))
  )
}

export async function runAgentMessage(
  svc: AvatarGateServices,
  frame: CallFrame,
  plan: { target: AgentTarget; text: string }
): Promise<unknown> {
  try {
    await messenger(svc).send(frame.hostId, plan.target, plan.text)
  } catch (error) {
    if (error instanceof AvatarGateError) {
      throw svc.refuse(frame, error.code, error.message, error.detail)
    }
    if (isAgentGoneError(error) || (plan.target.kind === 'chat' && isRemoteChatGoneError(error))) {
      throw svc.refuse(
        frame,
        'avatar_state_changed',
        `${describeAgent(plan.target)} stopped running, so the message wasn't delivered.`
      )
    }
    throw error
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
  const unanswerable = questions.unanswerable(call.source)
  if (unanswerable !== null) {
    throw svc.refuse(frame, 'avatar_verb_refused', unanswerable)
  }
  if (call.source.kind === 'agent-question') {
    await withCapability(svc, frame, () => requireAgentCapability(svc.deps.rpc, frame.hostId))
  }
  const refusal = await questions.ruleRefusal(call, frame.hostId)
  return {
    call,
    ruleCovers: refusal === null,
    ...(refusal === null && call.ruleId !== undefined ? { ruleId: call.ruleId } : {}),
    reasons: refusal === null ? [] : ['no-rule'],
    card: {
      summary: `Answer ${call.source.kind} ${JSON.stringify(call.source)}`,
      commands: [],
      prompts: [call.answer.text ?? call.answer.optionId ?? ''],
      worktreeId: null
    }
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

/** Only a liaison message may forward an in-host verb to the target's paired owner. */
export function parseInHostArgs(
  svc: AvatarGateServices,
  frame: CallFrame,
  rawArgs: unknown
): unknown {
  if (frame.hostId !== AVATAR_LOCAL_HOST_ID && frame.verb.name !== 'liaison_message') {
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
 * What an in-host verb with checked args would do: refuses a call a rule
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
  let prompts: string[] | undefined
  if (verb.name === 'liaison_message') {
    const { workstreamId, text } = AvatarLiaisonMessageArgs.parse(args)
    prompts = [text]
    const resolved = await svc.resolveTarget(frame, {
      kind: 'workstream',
      id: workstreamId,
      hostId: frame.hostId,
      repoId: null
    })
    frame.target = resolved.target
    context = resolved.context
    const scope = await svc.turnScope(frame.turn)
    if (!(scope !== null && targetInTurnScope(scope, resolved))) {
      reasons.push('out-of-scope')
    }
  }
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
    card: {
      summary: svc.summarize(frame),
      commands: [],
      worktreeId: null,
      ...(prompts && { prompts })
    },
    ...(ruleId === null ? {} : { ruleId })
  }
}

export async function forwardLiaisonMessage(
  svc: AvatarGateServices,
  frame: CallFrame,
  args: unknown
): Promise<{ sent: true }> {
  try {
    await svc.deps.rpc.call(frame.hostId, 'avatarAgent.liaisonMessage', {
      ...AvatarLiaisonMessageArgs.parse(args),
      operationId: mintAvatarOperationId(svc.now())
    })
  } catch (error) {
    if (!(error instanceof AvatarRpcCallError)) {
      throw error
    }
    const message =
      error.code === 'method_not_found'
        ? 'This paired host cannot receive avatar liaison messages.'
        : "The paired owner couldn't deliver the liaison message."
    throw svc.refuse(frame, 'avatar_verb_refused', message)
  }
  return { sent: true }
}
