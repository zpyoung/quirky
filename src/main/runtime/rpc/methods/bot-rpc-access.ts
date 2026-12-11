import type { BotDefinition } from '../../../../shared/bots/bot-types'
import { getBotServices, type BotServices } from '../../../bots/bot-services'
import type { RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { hasUserTransportProvenance } from '../user-transport-provenance'

export function requireBots(context: RpcContext): BotServices {
  const bound = getBotServices(context.runtime)
  if (bound === null) {
    throw new PublicRpcError(
      'unavailable',
      'bots_unavailable',
      [],
      undefined,
      'Bots run only on a desktop host.'
    )
  }
  return bound
}

/** Bot state is yours to read (desktop or phone) and open to local scripts, like the avatar's. */
export function assertBotReader(context: Pick<RpcContext, 'caller' | 'clientKind'>): void {
  if (
    hasUserTransportProvenance(context.caller, context.clientKind) ||
    context.caller?.kind === 'local-cli'
  ) {
    return
  }
  throw new PublicRpcError(
    'unauthorized',
    'caller_not_allowed',
    [],
    undefined,
    'Only the user or a local script can read bots.'
  )
}

/** Creating, changing, pausing and deleting bots is yours alone: only you instruct a bot. */
export function assertBotOwner(context: Pick<RpcContext, 'caller' | 'clientKind'>): void {
  if (!hasUserTransportProvenance(context.caller, context.clientKind)) {
    throw new PublicRpcError(
      'unauthorized',
      'caller_not_allowed',
      [],
      undefined,
      'Only the user can do this.'
    )
  }
}

export function notFound(what: string): PublicRpcError {
  return new PublicRpcError('not_found', 'bot_not_found', [], undefined, `${what} was not found.`)
}

export function requireBot(bound: BotServices, botId: string): BotDefinition {
  const bot = bound.runtime.store.getBot(botId)
  if (bot === null || bot.deletedAt !== null) {
    throw notFound('That bot')
  }
  return bot
}
