import { findAvatarVerb } from '../../shared/avatar/avatar-verbs'
import type { BotWorkerApproval } from '../bots/bot-worker-ask-binding'
import { runAsBotSession } from './avatar-gate-bots'
import { assertBotStillAuthorized } from './avatar-gate-bot-verbs'
import { AvatarGateError } from './avatar-gate-contract'
import { dispatchPlan } from './avatar-gate-dispatch'
import { planRpcCall } from './avatar-gate-rpc-plan'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'

export function approveBotWorker(
  gate: AvatarGateServices,
  args: BotWorkerApproval
): Promise<unknown> {
  return runAsBotSession(args.botSessionId, async () => {
    const { deps } = gate
    const bot = deps.bots?.roleOf(args.botSessionId)
    const verb = findAvatarVerb('approval.respond')
    if (bot?.origin !== 'owner' || verb?.binding !== 'rpc') {
      throw new AvatarGateError(
        'caller_not_allowed',
        'Only an owner-origin bot can approve a worker request.'
      )
    }
    const frame: CallFrame = {
      sessionId: args.botSessionId,
      hostId: args.hostId,
      turn: null,
      target: null,
      verb,
      bot,
      dryRun: false
    }
    const plan = await planRpcCall(gate, frame, verb, {
      request: { kind: 'chat', sessionId: args.workerSessionId, requestId: args.requestId },
      decision: 'approve'
    })
    const currentRule = deps.stores.rules.get(args.ruleId)
    if (
      plan.approval?.kind !== 'chat' ||
      plan.approval.request.revision !== args.revision ||
      plan.reasons.length !== 0 ||
      plan.liftedRuleId !== args.ruleId ||
      currentRule?.scope.kind !== 'bot' ||
      currentRule.scope.id !== bot.botId ||
      currentRule.state !== 'active'
    ) {
      throw gate.refuse(
        frame,
        'avatar_verb_refused',
        'This worker approval has no current, matching bot rule.'
      )
    }
    assertBotStillAuthorized(gate, frame)
    return dispatchPlan(gate, frame, plan)
  })
}
