import { readInjectedAgentSessionId } from '../../shared/agent-session-caller-env'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'

type PluginSystem = { enabled: boolean; headless: boolean; errors: string[] }

/** Null when the host predates the method. */
export async function readPluginSystem(ctx: HandlerContext): Promise<PluginSystem | null> {
  try {
    return (await ctx.client.call<PluginSystem>('plugins.system', {})).result
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      return null
    }
    throw error
  }
}

export const pluginTurnOn: CommandHandler = async (ctx) => {
  if (readInjectedAgentSessionId()) {
    throw new RuntimeClientError(
      'scope_denied',
      'Only a person can turn plugins on. Run this in your own terminal.'
    )
  }
  if (ctx.client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Run quirky plugin turn-on on the host that runs the plugins.'
    )
  }
  const response = await ctx.client.call<PluginSystem>('plugins.system', { turnOn: true })
  printResult(response, ctx.json, ({ errors }) =>
    ['Plugins are on.', ...errors.map((error) => `Bundled plugin not installed: ${error}`)].join(
      '\n'
    )
  )
}
