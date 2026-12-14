import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { BotSessionRole } from '../../shared/bots/bot-types'
import { projectGrants } from '../../shared/plugins/project-catalog'
import { toolCatalog } from '../../shared/plugins/plugin-tools'
import type { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { BotRuntime } from '../bots/bot-runtime'
import type { PluginService } from './plugin-service'

type Host = Pick<
  PluginService,
  'whenReady' | 'findValidPlugin' | 'activationState' | 'invokeCommand'
>
type Action = z.infer<typeof PluginRunActionParams>
type Listing = Omit<Action, 'input'> & z.infer<typeof toolCatalog>['tools'][number]
type Session = BotSessionRole & { sessionId: string }
type Sessions = Pick<BotRuntime, 'roleOf' | 'isRunnable'>

let owner: Host | null = null

export function installBotActionHost(service: Host | null) {
  owner = service
}

// Permission to deliver an item to a bot does not grant it access to the sender's tools.
const grants = z.record(z.string(), z.record(z.string(), projectGrants))
function approved(botId: string): Record<string, string[]> {
  try {
    const all = grants.parse(JSON.parse(process.env.QUIRKY_BOT_PLUGIN_SCOPES ?? '{}'))
    return Object.hasOwn(all, botId) ? (all[botId] ?? {}) : {}
  } catch {
    return {}
  }
}

export async function botPluginActions(sessions: Sessions, role: Session, action?: Action) {
  const host = owner
  const checkSession = () => {
    const current = sessions.roleOf(role.sessionId)
    if (
      host !== owner ||
      role.origin !== 'owner' ||
      current?.origin !== 'owner' ||
      current.botId !== role.botId ||
      current.chatId !== role.chatId ||
      !sessions.isRunnable(role.botId)
    ) {
      throw new Error('scope_denied')
    }
  }
  checkSession()
  if (!host) {
    if (!action) {
      return []
    }
    throw new Error('scope_denied')
  }
  await host.whenReady('invocation')
  checkSession()

  const invoke = async (pluginKey: string, projectKey: string, request?: Action) => {
    const plugin = host.findValidPlugin(pluginKey)
    const generation = plugin?.generation
    const { tools, botActions } = plugin?.manifest.contributes ?? {}
    if (
      !plugin ||
      !generation ||
      !tools ||
      !botActions ||
      (request && (request.generation !== generation || !botActions.includes(request.name)))
    ) {
      throw new Error('scope_denied')
    }
    const check = () => {
      checkSession()
      const live = host.findValidPlugin(pluginKey)
      const allowed = approved(role.botId)
      if (
        !Object.hasOwn(allowed, pluginKey) ||
        !allowed[pluginKey]?.includes(projectKey) ||
        !live ||
        live.generation !== generation ||
        host.activationState(live) !== 'approved' ||
        !live.projectScopes?.includes(projectKey)
      ) {
        throw new Error('scope_denied')
      }
    }
    check()
    const subject = createHash('sha256')
      .update(JSON.stringify([pluginKey, projectKey, role.botId, role.sessionId]))
      .digest('hex')
    const result = await host.invokeCommand(
      pluginKey,
      tools,
      request
        ? { method: 'call', projectKey, name: request.name, input: request.input }
        : { method: 'list', projectKey },
      { kind: 'bot', subject },
      undefined,
      check
    )
    check()
    return { result, generation, botActions }
  }
  if (action) {
    return (await invoke(action.pluginKey, action.projectKey, action)).result
  }
  const entries: Listing[] = []
  for (const [pluginKey, projects] of Object.entries(approved(role.botId))) {
    for (const projectKey of new Set(projects)) {
      try {
        const { result, generation, botActions } = await invoke(pluginKey, projectKey)
        for (const tool of toolCatalog.parse(result).tools) {
          if (botActions.includes(tool.name)) {
            entries.push({ pluginKey, projectKey, generation, version: 1, ...tool })
            if (entries.length === 128) {
              return entries
            }
          }
        }
      } catch {
        checkSession()
        // A disabled or missing provider does not hide other contributions.
      }
    }
  }
  return entries
}
