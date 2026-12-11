import { botMessageHeader } from '../../shared/avatar/avatar-agent-contract'
import {
  actionRuleVerdict,
  ruleAddsIrreversible,
  type AvatarRuleContext
} from '../../shared/avatar/avatar-rules'
import type { AvatarTarget } from '../../shared/avatar/avatar-types'
import {
  BOT_SESSION_MESSAGE_INTERVAL_MS,
  BOT_SESSION_USER_ACTIVE_MS
} from '../../shared/bots/bot-limits'
import type { BotItem, BotSessionRole } from '../../shared/bots/bot-types'
import { BOT_VERB_ARGS } from '../../shared/bots/bot-verbs'
import {
  pinBotPRMerge,
  runPinnedBotPRMerge,
  samePin,
  type BotPRMergePin
} from '../bots/pr/bot-pr-merge'
import type { ResolvedBotPR } from '../bots/pr/bot-pr-resolve'
import { AvatarAgentMessenger } from './avatar-agent-message'
import type { AvatarFloorReason } from './avatar-floor-hold'
import { parseLocalInHostArgs } from './avatar-gate-agent-verbs'
import { assertBotStillAuthorized } from './avatar-gate-bot-verbs'
import type { GateBotPort, GateBotPRPort } from './avatar-gate-bots'
import { AvatarGateError, type AvatarGateResult } from './avatar-gate-contract'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

const MERGE_RULE_VERB = 'hostedReview.merge'

/** The PR verbs an outsider chat may never call: they read or message your sessions. */
export const OUTSIDER_REFUSED_PR_VERBS: ReadonlySet<string> = new Set([
  'bot_pr_read',
  'bot_pr_owner',
  'bot_session_read',
  'bot_session_message'
])

// one message decision per session at a time, so two bots can't both pass the rate floor
const sessionLocks = new Map<string, Promise<unknown>>()

function withSessionLock<T>(targetKey: string, body: () => Promise<T>): Promise<T> {
  const previous = sessionLocks.get(targetKey) ?? Promise.resolve()
  const next = previous.then(body, body)
  const settled = next.catch(() => undefined)
  sessionLocks.set(targetKey, settled)
  void settled.then(() => {
    if (sessionLocks.get(targetKey) === settled) {
      sessionLocks.delete(targetKey)
    }
  })
  return next
}

function requirePRs(svc: AvatarGateServices, frame: CallFrame, bots: GateBotPort): GateBotPRPort {
  if (bots.prs === undefined) {
    throw svc.refuse(frame, 'avatar_verb_refused', 'PR verbs are not available on this host.')
  }
  return bots.prs
}

function requireItem(
  svc: AvatarGateServices,
  frame: CallFrame,
  prs: GateBotPRPort,
  role: BotSessionRole,
  itemId: string
): BotItem {
  const item = prs.openItem(role, itemId)
  if (item === null) {
    throw svc.refuse(frame, 'avatar_verb_refused', `Item ${itemId} is not an open item of yours.`)
  }
  return item
}

async function requirePR(
  svc: AvatarGateServices,
  frame: CallFrame,
  prs: GateBotPRPort,
  ref: string
): Promise<ResolvedBotPR> {
  const pr = await prs.resolve(ref)
  if (pr === null) {
    throw svc.refuse(frame, 'avatar_target_unresolved', `${ref} is not a PR in your repos here.`)
  }
  return pr
}

function minutesAgo(now: number, at: number | null): string {
  return at === null ? 'just now' : `${Math.max(0, Math.round((now - at) / 60_000))} min ago`
}

/**
 * A bot's message to a PR's owning session. Checks run in order: outsider, owner, your typing,
 * the per-session rate, then the send. A held message is not a floor ask and adds nothing to your
 * inbox; the bot learns it was held and the item records it.
 */
export async function invokeSessionMessage(
  svc: AvatarGateServices,
  bots: GateBotPort,
  frame: CallFrame,
  role: BotSessionRole,
  rawArgs: unknown
): Promise<AvatarGateResult> {
  if (role.origin === 'outsider') {
    throw svc.refuse(frame, 'avatar_verb_refused', 'Outsider chats cannot message sessions.')
  }
  const prs = requirePRs(svc, frame, bots)
  const args = BOT_VERB_ARGS.bot_session_message.parse(parseLocalInHostArgs(svc, frame, rawArgs))
  const item = requireItem(svc, frame, prs, role, args.itemId)
  svc.applyActionRules(frame, {
    workstreamId: null,
    repoId: null,
    projectId: null,
    botId: role.botId
  })
  const pr = await requirePR(svc, frame, prs, args.pr)
  const owner = await prs.owner(pr)
  if (owner === null || !owner.live || owner.target === null) {
    throw svc.refuse(frame, 'avatar_state_changed', 'This PR has no owning session to message.')
  }
  const { target, targetKey } = owner
  return withSessionLock(targetKey, async () => {
    const now = svc.now()
    const messenger = new AvatarAgentMessenger({
      rpc: svc.deps.rpc,
      agent: svc.deps.agent,
      now: () => svc.now()
    })
    if (await messenger.userTalking(AVATAR_LOCAL_HOST_ID, target)) {
      const presence = await svc.deps.agent.presence(target, now).catch(() => null)
      const lastPersonInputAt = presence?.lastPersonInputAt ?? null
      prs.activity(
        item.id,
        'held',
        lastPersonInputAt === null || presence?.focused === true
          ? "Wanted to message the owner, but you're active in that session."
          : `Wanted to message the owner, but you typed in that ${owner.kind} ${minutesAgo(now, lastPersonInputAt)}.`
      )
      return {
        result: {
          status: 'held',
          reason: 'user-active',
          lastPersonInputAt,
          retryAfter: (lastPersonInputAt ?? now) + BOT_SESSION_USER_ACTIVE_MS
        }
      }
    }
    const last = prs.lastSessionMessage(targetKey)
    if (last !== null && now - last.at < BOT_SESSION_MESSAGE_INTERVAL_MS) {
      throw svc.refuse(
        frame,
        'avatar_verb_refused',
        'That session got a bot message in the last 5 minutes.',
        { reason: 'session-rate', retryAt: last.at + BOT_SESSION_MESSAGE_INTERVAL_MS }
      )
    }
    assertBotStillAuthorized(svc, frame)
    try {
      await messenger.send(AVATAR_LOCAL_HOST_ID, target, args.text, {
        header: botMessageHeader(bots.botName(role.botId)),
        from: prs.botSource({ ...role, sessionId: frame.sessionId })
      })
    } catch (error) {
      throw error instanceof AvatarGateError
        ? svc.refuse(frame, error.code, error.message, error.detail)
        : error
    }
    prs.recordSessionMessage(targetKey, role.botId, now)
    prs.activity(item.id, 'message', args.note)
    svc.deps.stores.log.append({
      kind: 'action',
      target: null,
      body: {
        verb: frame.verb.name,
        method: null,
        host: frame.hostId,
        bot: role.botId,
        targetKey
      }
    })
    return { result: { status: 'sent', at: now } }
  })
}

/** The rule context of the PR's worktree, or of its repo when it has none, plus the bot. */
async function mergeRuleContext(
  svc: AvatarGateServices,
  frame: CallFrame,
  pr: ResolvedBotPR,
  botId: string
): Promise<AvatarRuleContext> {
  const worktree = pr.worktrees[0]
  const target: AvatarTarget =
    worktree === undefined
      ? { kind: 'repo', id: pr.repo.id, hostId: frame.hostId, repoId: pr.repo.id }
      : { kind: 'worktree', id: worktree.id, hostId: frame.hostId, repoId: pr.repo.id }
  const resolved = await svc.resolveTarget(frame, target)
  frame.target = resolved.target
  return { ...resolved.context, botId }
}

/** The merge rule verdict, under the `hostedReview.merge` name existing rules use. */
function mergeRuleId(
  svc: AvatarGateServices,
  frame: CallFrame,
  context: AvatarRuleContext
): string {
  const verdict = actionRuleVerdict(svc.deps.stores.rules.listActive(), MERGE_RULE_VERB, context)
  if (verdict.kind === 'refused') {
    throw svc.refuse(frame, 'avatar_rule_refused', 'A rule refuses this merge.', {
      ruleId: verdict.ruleId
    })
  }
  if (verdict.kind === 'merge-not-allowed') {
    throw svc.refuse(frame, 'avatar_merge_not_allowed', 'Merging needs a rule that allows it.')
  }
  return verdict.ruleId ?? ''
}

/**
 * A bot's merge, always pinned to a head commit and always under an allow rule. An owner-origin
 * turn names the head it checked and may merge only your PRs. An outsider turn may merge only a
 * PR on a local worktree, and always holds for you with the exact pinned action, which no rule
 * lifts; if anything moved while it was held, nothing merges.
 */
export async function invokePRMerge(
  svc: AvatarGateServices,
  bots: GateBotPort,
  frame: CallFrame,
  role: BotSessionRole,
  rawArgs: unknown
): Promise<AvatarGateResult> {
  const prs = requirePRs(svc, frame, bots)
  const args = BOT_VERB_ARGS.bot_pr_merge.parse(parseLocalInHostArgs(svc, frame, rawArgs))
  const item = requireItem(svc, frame, prs, role, args.itemId)
  const outsider = role.origin === 'outsider'
  if (!outsider && args.headSha === undefined) {
    throw svc.refuse(frame, 'invalid_args', 'Name the head commit you checked (headSha).')
  }
  const pr = await requirePR(svc, frame, prs, args.pr)
  if (outsider && pr.worktrees.length === 0) {
    throw svc.refuse(
      frame,
      'avatar_verb_refused',
      'An outsider chat can merge only a PR on a local worktree.'
    )
  }
  if (!outsider) {
    const viewer = await prs.viewerLogin()
    const author = pr.pr.authorLogin?.toLowerCase() ?? null
    if (viewer === null || author !== viewer.toLowerCase()) {
      throw svc.refuse(frame, 'avatar_verb_refused', 'A bot merges only PRs your owner authored.')
    }
  }
  const context = await mergeRuleContext(svc, frame, pr, role.botId)
  svc.applyActionRules(frame, context)
  const ruleId = mergeRuleId(svc, frame, context)
  const input = {
    pr,
    ...(args.headSha === undefined ? {} : { headSha: args.headSha }),
    ...(args.method === undefined ? {} : { method: args.method })
  }
  let pin: BotPRMergePin = await pinBotPRMerge(svc, frame, prs, input)
  const reasons: AvatarFloorReason[] = outsider ? ['outsider'] : []
  if (ruleAddsIrreversible(svc.deps.stores.rules.listActive(), MERGE_RULE_VERB, context)) {
    reasons.push('irreversible')
  }
  if (reasons.length > 0) {
    await svc.floor(frame, reasons, {
      summary: svc.summarize(frame),
      commands: [],
      actionDetails: pin.details,
      worktreeId: pr.worktrees[0]?.id ?? null
    })
    const held = pin
    try {
      const probe: CallFrame = { ...frame, dryRun: true }
      const after = await mergeRuleContext(svc, probe, pr, role.botId)
      svc.applyActionRules(probe, after)
      mergeRuleId(svc, probe, after)
      if (
        !reasons.includes('irreversible') &&
        ruleAddsIrreversible(svc.deps.stores.rules.listActive(), MERGE_RULE_VERB, after)
      ) {
        throw new AvatarGateError(
          'avatar_state_changed',
          'A rule now marks this merge irreversible.'
        )
      }
      pin = await pinBotPRMerge(svc, probe, prs, input)
    } catch (error) {
      if (error instanceof AvatarGateError) {
        throw svc.refuse(frame, 'avatar_state_changed', `It changed while held: ${error.message}`, {
          changed: [error.code]
        })
      }
      throw error
    }
    if (!samePin(held, pin)) {
      throw svc.refuse(
        frame,
        'avatar_state_changed',
        'The PR, head or merge action changed while held.',
        {
          changed: ['request']
        }
      )
    }
  }
  assertBotStillAuthorized(svc, frame)
  const result = await runPinnedBotPRMerge(svc, frame, prs, pr, pin)
  const rule = svc.deps.stores.rules.listActive().find((candidate) => candidate.id === ruleId)
  const sha = result.headSha.slice(0, 7)
  const how = result.method === null ? '' : ` (${result.method})`
  const under = rule === undefined ? '' : ` under rule "${rule.text}"`
  prs.activity(
    item.id,
    'merged',
    result.status === 'enqueued'
      ? `Queued to merge at ${sha}${how}${under}.`
      : `Merged at ${sha}${how}${under}.`
  )
  svc.deps.stores.log.append({
    kind: 'action',
    target: frame.target,
    body: {
      verb: frame.verb.name,
      method: pin.path === 'worktree' ? 'hostedReview.mergePinned' : 'mergePR',
      host: frame.hostId,
      bot: role.botId,
      ruleId,
      headSha: result.headSha
    }
  })
  return { result: { ...result, ruleId } }
}
