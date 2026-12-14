import { BotsDeliveryParams, type BotsOkResult } from '../../../../shared/rpc-contract/bots-params'
import { defineMethod } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { assertBotOwner, requireBot, requireBots } from './bot-rpc-access'

/** Your decision on one of a bot's deliveries, from the desktop or the phone, gated on `bots.v1`. */
export const BOT_DELIVERY_METHODS = [
  defineMethod({
    name: 'bots.delivery',
    permission: 'workspace',
    params: BotsDeliveryParams,
    handler: ({ botId, deliveryId, action }, context): BotsOkResult => {
      assertBotOwner(context)
      const bound = requireBots(context)
      requireBot(bound, botId)
      if (!bound.runtime.decideDelivery(botId, deliveryId, action)) {
        throw new PublicRpcError(
          'conflict',
          'delivery_state',
          [],
          undefined,
          'That delivery changed; refresh and try again.'
        )
      }
      return { ok: true }
    }
  })
]
