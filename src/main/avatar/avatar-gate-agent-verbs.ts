import { z } from 'zod'
import {
  AgentTargetSchema,
  QuestionSourceSchema,
  type AgentTarget
} from '../../shared/avatar/avatar-agent-contract'
import { findAvatarVerb } from '../../shared/avatar/avatar-verbs'
import { AvatarAgentMessenger, requireAgentCapability } from './avatar-agent-message'
import type { AvatarFloorReason } from './avatar-floor-hold'
import { AvatarGateError } from './avatar-gate-contract'
import { planRpcCall } from './avatar-gate-rpc-plan'
import {
  hostIdFrom,
  type AvatarGateServices,
  type AvatarHoldCard,
  type CallFrame
} from './avatar-gate-services'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

const MESSAGE_ARGS = z.object({ target: AgentTargetSchema, text: z.string() })
const ANSWER_ARGS = z.object({
  source: QuestionSourceSchema,
  answer: z.object({ optionId: z.string().optional(), text: z.string().optional() }),
  ruleId: z.string().optional()
})
const CHECK_ARGS = z.object({ verb: z.string(), args: z.unknown(), host: z.string().optional() })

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

/** Notes an `agent.read` so a later out-of-scope action is labelled as possibly prompted by it. */
export function agentReadLabel(rawArgs: unknown): string | null {
  const parsed = z.object({ target: AgentTargetSchema }).safeParse(rawArgs)
  return parsed.success ? describeAgent(parsed.data.target) : null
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

/**
 * `avatar.check`: runs a call through the gate's checks without running it, holding it or logging
 * it, and says whether it would run, hold (and why) or be refused (and with which code).
 */
export async function checkCall(
  svc: AvatarGateServices,
  frame: CallFrame,
  rawArgs: unknown
): Promise<unknown> {
  const parsed = CHECK_ARGS.safeParse(rawArgs)
  if (!parsed.success) {
    throw svc.refuse(frame, 'invalid_args', parsed.error.message)
  }
  const inner = findAvatarVerb(parsed.data.verb)
  if (inner === undefined) {
    return {
      outcome: 'would-refuse',
      code: 'avatar_verb_refused',
      message: `${parsed.data.verb} is not an avatar verb.`
    }
  }
  const hostId = hostIdFrom(parsed.data.host)
  if (hostId !== AVATAR_LOCAL_HOST_ID && !svc.deps.rpc.isPairedHost(hostId)) {
    return {
      outcome: 'would-refuse',
      code: 'host_not_paired',
      message: `${parsed.data.host} is not a paired host.`
    }
  }
  const probe: CallFrame = { ...frame, verb: inner, hostId, target: null, dryRun: true }
  try {
    if (inner.effect === 'read') {
      return { outcome: 'would-run', reasons: [] }
    }
    if (inner.binding === 'rpc') {
      const plan = await planRpcCall(svc, probe, inner, parsed.data.args)
      return {
        outcome: plan.reasons.length === 0 ? 'would-run' : 'would-hold',
        reasons: plan.reasons,
        rule: plan.liftedRuleId ?? plan.actionRuleId
      }
    }
    if (inner.name === 'agent.message') {
      const plan = await planAgentMessage(svc, probe, parsed.data.args)
      return {
        outcome: plan.reasons.length === 0 ? 'would-run' : 'would-hold',
        reasons: plan.reasons
      }
    }
    if (inner.name === 'question.answer') {
      const plan = await planQuestionAnswer(svc, probe, parsed.data.args)
      return {
        outcome: plan.reasons.length === 0 ? 'would-run' : 'would-hold',
        reasons: plan.reasons,
        rule: plan.ruleId ?? null
      }
    }
    return { outcome: 'would-run', reasons: [], note: 'not checked in detail' }
  } catch (error) {
    if (error instanceof AvatarGateError) {
      return { outcome: 'would-refuse', code: error.code, message: error.message }
    }
    throw error
  }
}
