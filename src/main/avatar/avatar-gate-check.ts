import { z } from 'zod'
import { findAvatarVerb } from '../../shared/avatar/avatar-verbs'
import type { AvatarFloorReason } from './avatar-floor-hold'
import { AvatarGateError } from './avatar-gate-contract'
import {
  parseLocalInHostArgs,
  planAgentMessage,
  planInHostVerb,
  planQuestionAnswer
} from './avatar-gate-agent-verbs'
import { planRpcCall } from './avatar-gate-rpc-plan'
import { hostIdFrom, type AvatarGateServices, type CallFrame } from './avatar-gate-services'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

const CHECK_ARGS = z.object({ verb: z.string(), args: z.unknown(), host: z.string().optional() })

function wouldRefuse(code: string, message: string): Record<string, unknown> {
  return { outcome: 'would-refuse', code, message }
}

function outcomeOf(
  reasons: readonly AvatarFloorReason[],
  rule: string | null,
  lifted: readonly AvatarFloorReason[] = []
): Record<string, unknown> {
  return {
    outcome: reasons.length === 0 ? 'would-run' : 'would-hold',
    reasons,
    rule,
    ...(lifted.length === 0 ? {} : { liftedReasons: lifted })
  }
}

async function dryRun(
  svc: AvatarGateServices,
  probe: CallFrame,
  rawArgs: unknown
): Promise<Record<string, unknown>> {
  const { verb } = probe
  if (verb.binding === 'rpc') {
    if (verb.effect === 'read') {
      const prepared = verb.prepare(rawArgs, probe.hostId)
      if (!prepared.ok) {
        throw svc.refuse(probe, 'invalid_args', prepared.error.message)
      }
      probe.target = prepared.call.target
      if (prepared.call.refusal !== null) {
        throw svc.refuse(probe, 'avatar_verb_refused', prepared.call.refusal)
      }
      return outcomeOf([], null)
    }
    const plan = await planRpcCall(svc, probe, verb, rawArgs)
    return outcomeOf(plan.reasons, plan.liftedRuleId ?? plan.actionRuleId, plan.liftedReasons)
  }
  if (verb.name === 'agent.message') {
    return outcomeOf((await planAgentMessage(svc, probe, rawArgs)).reasons, null)
  }
  if (verb.name === 'question.answer') {
    const plan = await planQuestionAnswer(svc, probe, rawArgs)
    return outcomeOf(plan.reasons, plan.ruleId ?? null)
  }
  if (verb.name === 'needsYou.list') {
    parseLocalInHostArgs(svc, probe, rawArgs)
    return outcomeOf([], null)
  }
  if (verb.effect === 'read') {
    return outcomeOf([], null)
  }
  const plan = await planInHostVerb(svc, probe, parseLocalInHostArgs(svc, probe, rawArgs))
  return outcomeOf(plan.reasons, plan.ruleId ?? null)
}

/**
 * `avatar.check`: runs a call through the gate's checks without running it, holding it or logging
 * it, and says whether it would run, hold (and why, and which rule lifts what) or be refused (and
 * with which code).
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
    return wouldRefuse('avatar_verb_refused', `${parsed.data.verb} is not an avatar verb.`)
  }
  const hostId = hostIdFrom(parsed.data.host)
  if (hostId !== AVATAR_LOCAL_HOST_ID && !svc.deps.rpc.isPairedHost(hostId)) {
    return wouldRefuse('host_not_paired', `${parsed.data.host} is not a paired host.`)
  }
  const probe: CallFrame = { ...frame, verb: inner, hostId, target: null, dryRun: true }
  try {
    return await dryRun(svc, probe, parsed.data.args)
  } catch (error) {
    if (error instanceof AvatarGateError) {
      return wouldRefuse(error.code, error.message)
    }
    throw error
  }
}
