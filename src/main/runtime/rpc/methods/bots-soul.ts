import {
  BotsSoulSettleParams,
  type BotsBotResult
} from '../../../../shared/rpc-contract/bots-params'
import { BotSoulError } from '../../../bots/bot-soul'
import { defineMethod } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { assertBotOwner, notFound, requireBots } from './bot-rpc-access'

function soulRefusal(error: unknown): unknown {
  if (!(error instanceof BotSoulError)) {
    return error
  }
  if (error.code === 'not_found') {
    return notFound('That bot')
  }
  return new PublicRpcError('conflict', error.code, [], undefined, error.message)
}

/**
 * Settles a pending change to a bot's soul file: the owner applies or discards the exact version
 * they saw.
 */
export const BOT_SOUL_METHODS = [
  defineMethod({
    name: 'bots.soulApply',
    permission: 'workspace',
    params: BotsSoulSettleParams,
    handler: async ({ botId, hash }, context): Promise<BotsBotResult> => {
      assertBotOwner(context)
      try {
        return { bot: await requireBots(context).soul.apply(botId, hash) }
      } catch (error) {
        throw soulRefusal(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.soulDiscard',
    permission: 'workspace',
    params: BotsSoulSettleParams,
    handler: async ({ botId, hash }, context): Promise<BotsBotResult> => {
      assertBotOwner(context)
      try {
        return { bot: await requireBots(context).soul.discard(botId, hash) }
      } catch (error) {
        throw soulRefusal(error)
      }
    }
  })
]
