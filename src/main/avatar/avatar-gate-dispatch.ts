import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { makePaneKey } from '../../shared/stable-pane-id'
import { isAgentLaunchResult } from '../../shared/agent-launch-intent'
import { toolResult } from '../../shared/plugins/plugin-tools'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  waitForAvatarChatReport
} from './avatar-chat-follow-up'
import { avatarTerminalReportPrompt } from './avatar-terminal-report'
import type { AvatarRpcVerb } from '../../shared/avatar/avatar-verb-definition'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import { cancelChatTurn, respondToChatApproval } from './avatar-chat-requests'
import { AvatarGateError } from './avatar-gate-contract'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import { planRpcCall, type RpcPlan } from './avatar-gate-rpc-plan'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'
import { avatarTerminalLimitError } from './avatar-terminal-limit'
import {
  mintBotWorkerLaunchBinding,
  type BotWorkerLaunchBinding
} from '../bots/bot-worker-launch-proof'

const DECISION = z.looseObject({ decision: z.enum(['approve', 'deny']) })
const SESSION = z.looseObject({ sessionId: z.string() })
const TERMINAL = z.looseObject({ terminal: z.string() })
const LAUNCH_PROMPT = z.looseObject({ text: z.string() })
const STARTUP_PROMPT = z.looseObject({
  startupAgent: z.string(),
  startupPrompt: z.string().refine((text) => text.trim().length > 0)
})
const CREATED_TERMINAL = z.looseObject({
  startupTerminal: z.looseObject({
    spawned: z.literal(true),
    handle: z.string().min(1),
    paneKey: z.string()
  })
})

/**
 * Plans the call again after you approved its hold. Anything that wasn't held for, or that no
 * longer matches what you saw, refuses `avatar_state_changed` and names what changed: the request,
 * the approved request's input, or a reason that wasn't there before.
 */
export async function recheckAfterApproval(
  svc: AvatarGateServices,
  frame: CallFrame,
  verb: AvatarRpcVerb,
  rawArgs: unknown,
  before: RpcPlan
): Promise<RpcPlan> {
  const probe: CallFrame = { ...frame, dryRun: true }
  let after: RpcPlan
  try {
    after = await planRpcCall(svc, probe, verb, rawArgs)
  } catch (error) {
    if (error instanceof AvatarGateError) {
      throw svc.refuse(frame, 'avatar_state_changed', `It changed while held: ${error.message}`, {
        changed: [error.code]
      })
    }
    throw error
  }
  const changed: string[] = []
  if (after.call.requestDigest !== before.call.requestDigest) {
    changed.push('request')
  }
  if (after.approval?.inputDigest !== before.approval?.inputDigest) {
    changed.push('approved request')
  }
  if (
    verb.name === 'worktree.rm' &&
    !frame.reviewedWorktreeBatch &&
    JSON.stringify(after.card.verified) !== JSON.stringify(before.card.verified)
  ) {
    changed.push('worktree removal review')
  }
  if (
    before.card.review !== undefined &&
    JSON.stringify(after.card.verified) !== JSON.stringify(before.card.verified)
  ) {
    changed.push('the change you reviewed')
  }
  for (const reason of after.reasons) {
    if (!before.reasons.includes(reason)) {
      changed.push(`new hold: ${reason}`)
    }
  }
  if (changed.length > 0) {
    throw svc.refuse(
      frame,
      'avatar_state_changed',
      `It changed while held: ${changed.join(', ')}.`,
      {
        changed
      }
    )
  }
  return after
}

async function runWire(svc: AvatarGateServices, frame: CallFrame, plan: RpcPlan): Promise<unknown> {
  const { rpc } = svc.deps
  const { call, approval } = plan
  if (approval?.kind === 'chat') {
    const { decision } = DECISION.parse(call.params)
    return respondToChatApproval(rpc, frame.hostId, approval.sessionId, approval.request, decision)
  }
  if (approval?.kind === 'heimdall') {
    return rpc.call(frame.hostId, 'heimdall:command', {
      target: localWatcherTarget(approval.watcherId),
      expectedOwner: approval.open.ownerFence,
      command: { kind: 'approve', scope: approval.open.scope }
    })
  }
  if (call.method === 'agentSession.cancel') {
    return cancelChatTurn(rpc, frame.hostId, SESSION.parse(call.params).sessionId)
  }
  if (
    frame.verb.name === 'agent.interrupt' &&
    frame.hostId === AVATAR_LOCAL_HOST_ID &&
    call.method === 'terminal.send'
  ) {
    svc.deps.agent.noteTerminalWrite(TERMINAL.parse(call.params).terminal, svc.now())
  }
  // a bot's sent call finishes after Stop, so the worker it started is still recorded as its own
  return frame.signal === undefined || frame.bot !== undefined
    ? rpc.call(frame.hostId, call.method, call.params)
    : rpc.call(frame.hostId, call.method, call.params, frame.signal)
}

/**
 * Binds a bot's worker launch on a paired host to a fresh secret, so that host can tell the bot's
 * later claim apart from any other session on this desktop. A local launch needs none: the host
 * already knows the avatar session that made it.
 */
export function bindBotWorkerLaunch(
  frame: CallFrame,
  plan: RpcPlan
): { plan: RpcPlan; binding: BotWorkerLaunchBinding | null } {
  const { params } = plan.call
  if (
    frame.bot === undefined ||
    frame.hostId === AVATAR_LOCAL_HOST_ID ||
    plan.call.method !== 'agent.launch' ||
    typeof params !== 'object' ||
    params === null
  ) {
    return { plan, binding: null }
  }
  const binding = mintBotWorkerLaunchBinding()
  return {
    plan: { ...plan, call: { ...plan.call, params: { ...params, workerOrigin: binding.origin } } },
    binding
  }
}

const FAILURE_REASON_MAX_CHARS = 1000

/** The host's own sentence for a failed call, kept so the action row can say why. */
function failureReason(error: AvatarRpcCallError): { reason?: string } {
  const reason = error.message.trim()
  if (reason === '' || reason === error.code) {
    return {}
  }
  return { reason: reason.slice(0, FAILURE_REASON_MAX_CHARS) }
}

/** Sends the planned call to its host, in the form the method takes, logging a failure the host reports. */
export async function dispatchPlan(
  svc: AvatarGateServices,
  frame: CallFrame,
  plan: RpcPlan
): Promise<unknown> {
  const requestedAt = svc.now()
  const startup =
    plan.call.method === 'worktree.create' ? STARTUP_PROMPT.safeParse(plan.call.params) : null
  const launchParams =
    frame.bot === undefined &&
    frame.hostId === AVATAR_LOCAL_HOST_ID &&
    (plan.call.method === 'agent.launch' || startup?.success === true) &&
    typeof plan.call.params === 'object' &&
    plan.call.params !== null
      ? plan.call.params
      : null
  // reserve the pane before launch: an argv prompt can finish before the launch reply arrives
  const paneKey = launchParams === null ? null : makePaneKey(randomUUID(), randomUUID())
  const reportWait =
    paneKey === null
      ? null
      : waitForAvatarChatReport(avatarTerminalReportKey(paneKey), paneKey, requestedAt)
  const launchPrompt = LAUNCH_PROMPT.safeParse(
    launchParams !== null && 'prompt' in launchParams ? launchParams.prompt : undefined
  )
  const dispatched =
    paneKey === null
      ? plan
      : {
          ...plan,
          call: {
            ...plan.call,
            params: {
              ...launchParams,
              ...(startup?.success === true && reportWait !== null
                ? {
                    startupPaneKey: paneKey,
                    startupPrompt: avatarTerminalReportPrompt(
                      startup.data.startupPrompt,
                      reportWait
                    )
                  }
                : {
                    paneKey,
                    ...(reportWait !== null && launchPrompt.success
                      ? {
                          prompt: {
                            ...launchPrompt.data,
                            text: avatarTerminalReportPrompt(launchPrompt.data.text, reportWait)
                          }
                        }
                      : {})
                  })
            }
          }
        }
  try {
    const result = await runWire(svc, frame, dispatched)
    const pluginResult =
      plan.call.method === 'plugins.runAction' ? toolResult.safeParse(result) : null
    if (pluginResult?.success && !pluginResult.data.ok) {
      throw new AvatarRpcCallError(pluginResult.data.code, pluginResult.data.message)
    }
    const created = startup?.success === true ? CREATED_TERMINAL.safeParse(result) : null
    const terminalStarted =
      startup?.success === true
        ? created?.success === true && created.data.startupTerminal.paneKey === paneKey
        : isAgentLaunchResult(result) &&
          result.outcome.kind === 'terminal' &&
          result.prompt?.outcome === 'handed-to-terminal' &&
          result.prompt.delivery === 'submit'
    if (reportWait !== null && !terminalStarted) {
      endAvatarChatReportWait(reportWait)
    }
    if (
      frame.bot === undefined &&
      frame.hostId === AVATAR_LOCAL_HOST_ID &&
      plan.call.method === 'agent.launch' &&
      isAgentLaunchResult(result) &&
      result.outcome.kind === 'structured' &&
      result.prompt?.outcome === 'journaled'
    ) {
      waitForAvatarChatReport(
        result.outcome.sessionId,
        result.prompt.messageId,
        requestedAt,
        reportWait === null ? {} : { reportId: reportWait.messageId }
      )
    }
    return result
  } catch (error) {
    if (reportWait !== null) {
      endAvatarChatReportWait(reportWait)
    }
    if (error instanceof AvatarRpcCallError) {
      svc.deps.stores.log.append({
        kind: 'action',
        target: frame.target,
        body: {
          verb: frame.verb.name,
          method: plan.call.method,
          host: frame.hostId,
          ...(plan.call.method === 'plugins.runAction'
            ? { failed: `${error.code}: ${error.message}` }
            : { failed: error.code, ...failureReason(error) })
        }
      })
    }
    if (error instanceof AvatarGateError && error.code === 'avatar_state_changed') {
      throw svc.refuse(frame, error.code, error.message, error.detail)
    }
    throw error instanceof AvatarRpcCallError ? (avatarTerminalLimitError(error) ?? error) : error
  }
}
