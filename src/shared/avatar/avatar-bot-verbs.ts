import { z } from 'zod'
import { BOT_INSTRUCTIONS_MAX, BOT_NAME_MAX } from '../bots/bot-limits'
import { BOT_CHANNEL_VALUES } from '../bots/bot-types'
import { NonEmpty } from './avatar-verb-arg-schemas'
import { inHostVerb } from './avatar-verb-definition'

const BotNameArg = z.string().trim().min(1).max(BOT_NAME_MAX)

/** Each verb's args, so the code that runs a verb parses with the same schema the gate checked. */
export const AVATAR_BOT_VERB_ARGS = {
  bot_draft: z
    .object({
      name: BotNameArg,
      instructions: z.string().trim().min(1).max(BOT_INSTRUCTIONS_MAX),
      channels: z.array(z.enum(BOT_CHANNEL_VALUES)).max(BOT_CHANNEL_VALUES.length).optional(),
      template: z.enum(['pr-shepherd', 'release-watcher']).optional()
    })
    .strict(),
  bot_message: z.object({ botId: NonEmpty, text: z.string().trim().min(1).max(4000) }).strict(),
  bot_list: z.object({}).strict()
}

/** Avatar verbs for bots: draft one for your confirmation, list them, and message one. */
export const AVATAR_BOT_VERBS = [
  inHostVerb({
    name: 'bot_draft',
    tier: 'found',
    keywords: ['make a bot', 'new bot', 'create bot', 'standing worker', 'draft bot'],
    summary:
      'Draft a bot for the user to confirm word for word: name, instructions and channels. Nothing is created until they press Create bot',
    effect: 'mutate',
    args: AVATAR_BOT_VERB_ARGS.bot_draft
  }),
  inHostVerb({
    name: 'bot_message',
    tier: 'found',
    keywords: ['tell bot', 'ask bot', 'message bot', 'send to bot'],
    summary: "Send a bot a message on the user's behalf; it opens a new chat in that bot",
    effect: 'mutate',
    args: AVATAR_BOT_VERB_ARGS.bot_message
  }),
  inHostVerb({
    name: 'bot_list',
    tier: 'found',
    keywords: ['bots', 'list bots', 'bot status', 'bot items'],
    summary: 'List the bots, with their open items and status',
    effect: 'read',
    args: AVATAR_BOT_VERB_ARGS.bot_list
  })
] as const
