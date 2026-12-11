import type { BotSessionRole } from '../../shared/bots/bot-types'
import { BOT_VERB_ARGS } from '../../shared/bots/bot-verbs'
import { AvatarGateError } from '../avatar/avatar-gate-contract'
import type { BotGmailSendPlan } from '../avatar/avatar-gate-bots'
import type { BotPRAccess } from './pr/bot-pr-access'

export type BotChannelVerbs = {
  slackReply(role: BotSessionRole & { sessionId: string }, text: string): Promise<void>
  gmailDraft(role: BotSessionRole & { sessionId: string }, text: string): Promise<unknown>
  prepareGmailSend(role: BotSessionRole & { sessionId: string }, id: string): BotGmailSendPlan
}

const CHANNEL_VERBS: ReadonlySet<string> = new Set([
  'bot_pr_read',
  'bot_pr_owner',
  'bot_session_read',
  'bot_slack_reply',
  'bot_gmail_draft'
])

/**
 * True for the `bot_*` verbs that reach a channel (PRs, sessions, Slack, Gmail) rather than the
 * bot's own store.
 */
export function isBotChannelVerb(verb: string): boolean {
  return CHANNEL_VERBS.has(verb)
}

function refuse(message: string): AvatarGateError {
  return new AvatarGateError('avatar_verb_refused', message)
}

/**
 * Runs a channel verb for a bot session, refusing when this host has no such channel. The gate has
 * already checked the caller; PR and session reads check their own scope in `BotPRAccess`.
 */
export async function runBotChannelVerb(
  verb: string,
  args: unknown,
  role: BotSessionRole & { sessionId: string },
  ports: { channels: BotChannelVerbs | undefined; prs: BotPRAccess | undefined }
): Promise<unknown> {
  const { channels, prs } = ports
  switch (verb) {
    case 'bot_pr_read':
    case 'bot_pr_owner':
    case 'bot_session_read':
      if (prs === undefined) {
        throw refuse('PR verbs are not available on this host.')
      }
      return prs.runRead(verb, args, role)
    case 'bot_slack_reply': {
      const { text } = BOT_VERB_ARGS.bot_slack_reply.parse(args)
      if (channels === undefined) {
        throw refuse('Slack is not available on this host.')
      }
      await channels.slackReply(role, text)
      return { posted: true }
    }
    case 'bot_gmail_draft': {
      const { text } = BOT_VERB_ARGS.bot_gmail_draft.parse(args)
      if (channels === undefined) {
        throw refuse('Gmail is not available on this host.')
      }
      return channels.gmailDraft(role, text)
    }
    default:
      throw refuse(`${verb} is not a bot verb.`)
  }
}
