import {
  effectiveActionRule,
  ruleAddsIrreversible,
  ruleApplies,
  ruleIsConfirmed
} from '../../shared/avatar/avatar-rules'
import { OUTSIDER_RULE_VERBS } from '../../shared/bots/bot-rule-verbs'
import type { BotSessionRole } from '../../shared/bots/bot-types'
import { BOT_VERB_ARGS, isBotInHostVerb } from '../../shared/bots/bot-verbs'
import type { AvatarFloorReason } from './avatar-floor-hold'
import { parseLocalInHostArgs } from './avatar-gate-agent-verbs'
import type { GateBotPort } from './avatar-gate-bots'
import type { AvatarGateResult } from './avatar-gate-contract'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'

const NO_TARGET = { workstreamId: null, repoId: null, projectId: null }

export function assertBotStillAuthorized(svc: AvatarGateServices, frame: CallFrame): void {
  const role = frame.bot
  if (role === undefined) {
    return
  }
  const bots = svc.deps.bots
  const live = bots?.roleOf(frame.sessionId)
  if (
    frame.signal?.aborted === true ||
    live?.botId !== role.botId ||
    live.chatId !== role.chatId ||
    live.origin !== role.origin ||
    !bots?.isRunnable(role.botId)
  ) {
    throw svc.refuse(
      frame,
      'avatar_state_changed',
      'This bot session can no longer run this action.'
    )
  }
}

export async function invokeBotInHost(
  svc: AvatarGateServices,
  bots: GateBotPort,
  frame: CallFrame,
  role: BotSessionRole,
  rawArgs: unknown
): Promise<AvatarGateResult> {
  if (!isBotInHostVerb(frame.verb.name)) {
    throw svc.refuse(frame, 'avatar_verb_refused', `${frame.verb.name} is not a bot verb.`)
  }
  const args = parseLocalInHostArgs(svc, frame, rawArgs)
  if (
    role.origin === 'outsider' &&
    (frame.verb.name === 'bot_plugin_list' || frame.verb.name === 'bot_plugin_run')
  ) {
    throw svc.refuse(frame, 'avatar_verb_refused', 'Outsider chats cannot use plugin actions.')
  }
  if (frame.verb.name === 'bot_gmail_send') {
    return sendGmailDraft(svc, bots, frame, role, args)
  }
  if (
    role.origin === 'outsider' &&
    (frame.verb.name === 'question.answer' || frame.verb.name === 'approval.respond')
  ) {
    throw svc.refuse(
      frame,
      'avatar_verb_refused',
      'An outsider chat cannot decide a worker request.'
    )
  }
  if (frame.verb.effect === 'mutate') {
    const context = { ...NO_TARGET, botId: role.botId }
    svc.applyActionRules(frame, context)
    const rules = svc.deps.stores.rules.listActive()
    const rule = effectiveActionRule(rules, frame.verb.name, context)
    const outsiderException =
      frame.verb.name === 'bot_remember' ||
      frame.verb.name === 'bot_gmail_draft' ||
      (Object.hasOwn(OUTSIDER_RULE_VERBS, frame.verb.name) &&
        rule?.scope.kind === 'bot' &&
        rule.action?.effect === 'allow')
    const reasons: AvatarFloorReason[] = []
    if (frame.verb.name === 'bot_plugin_run') {
      reasons.push('approved-action')
    }
    if (role.origin === 'outsider' && frame.verb.name === 'bot_forget') {
      throw svc.refuse(frame, 'avatar_verb_refused', 'An outsider chat cannot erase memory.')
    }
    if (role.origin === 'outsider' && !outsiderException) {
      reasons.push('outsider')
    }
    if (ruleAddsIrreversible(rules, frame.verb.name, context)) {
      reasons.push('irreversible')
    }
    if (reasons.length > 0) {
      await svc.floor(frame, reasons, {
        summary: svc.summarize(frame),
        commands: [],
        actionDetails: [frame.verb.name, JSON.stringify(args, null, 2)],
        worktreeId: null
      })
      svc.applyActionRules(frame, context)
    }
  }
  assertBotStillAuthorized(svc, frame)
  const result = await bots.run(frame.verb.name, args, { ...role, sessionId: frame.sessionId })
  if (frame.verb.effect === 'mutate') {
    svc.deps.stores.log.append({
      kind: 'action',
      target: null,
      body: { verb: frame.verb.name, method: null, host: frame.hostId, bot: role.botId }
    })
  }
  return { result }
}

async function sendGmailDraft(
  svc: AvatarGateServices,
  bots: GateBotPort,
  frame: CallFrame,
  role: BotSessionRole,
  args: unknown
): Promise<AvatarGateResult> {
  if (bots.prepareGmailSend === undefined) {
    throw svc.refuse(frame, 'avatar_verb_refused', 'Gmail is not available on this host.')
  }
  const { draftId } = BOT_VERB_ARGS.bot_gmail_send.parse(args)
  const plan = bots.prepareGmailSend({ ...role, sessionId: frame.sessionId }, draftId)
  const { recipient } = plan
  const context = { ...NO_TARGET, botId: role.botId, recipient }
  svc.applyActionRules(frame, context)
  const rules = svc.deps.stores.rules.listActive()
  const allowed = rules.some(
    (rule) =>
      rule.scope.kind === 'bot' &&
      ruleApplies(rule, context) &&
      ruleIsConfirmed(rule) &&
      rule.action?.verb === frame.verb.name &&
      rule.action.effect === 'allow' &&
      rule.action.recipient === recipient
  )
  const reasons: AvatarFloorReason[] = allowed ? [] : ['no-rule']
  if (!allowed && role.origin === 'outsider') {
    reasons.push('outsider')
  }
  if (ruleAddsIrreversible(rules, frame.verb.name, context)) {
    reasons.push('irreversible')
  }
  if (reasons.length > 0) {
    await svc.floor(frame, reasons, {
      summary: 'Send this Gmail reply',
      commands: [],
      actionDetails: plan.details,
      worktreeId: null
    })
    svc.applyActionRules(frame, context)
  }
  assertBotStillAuthorized(svc, frame)
  const result = await plan.send()
  svc.deps.stores.log.append({
    kind: 'action',
    target: null,
    body: { verb: frame.verb.name, method: null, host: frame.hostId, bot: role.botId, recipient }
  })
  return { result }
}
