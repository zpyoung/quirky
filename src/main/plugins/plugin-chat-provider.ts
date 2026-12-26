// Finds the plugin that answers a chat's questions of one kind, from the manifests of the plugins the
// chat is granted, and asks it through the checks every plugin action goes through.

import { z } from 'zod'
import { toolResult } from '../../shared/plugins/plugin-tools'
import type { HarnessChat } from '../pi/harness-bridge/chat-capabilities'
import type { ChatPluginAnswer, MissingChatPlugin } from '../pi/harness-bridge/chat-plugin-answer'
import { runAvatarAction } from './plugin-avatar-actions'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { readableScopes, refusedReason, type HarnessPluginHost } from './plugin-harness-chat-scopes'

type Manifest = ValidDiscoveredPlugin['manifest']
type Recognizes = {
  /** Whether a plugin answers this kind of question, in whatever version. */
  answers: (manifest: Manifest) => boolean
  /** Whether chats may ask this version of it. */
  isOpenToChats: (manifest: Manifest) => boolean
}
type Usable = { plugin: ValidDiscoveredPlugin; projectKey: string; generation: string }
type Standing =
  | { status: 'ready'; first: Usable; others: Usable[] }
  | { status: 'unavailable'; reason: MissingChatPlugin }

/** Starts no plugin. */
export async function chatPluginStanding(
  host: HarnessPluginHost,
  chat: HarnessChat,
  { answers, isOpenToChats }: Recognizes
): Promise<Standing> {
  const scopes = await readableScopes(host, chat)
  const discovered = host.getDiscovered()
  const ready = discovered
    .flatMap((plugin) =>
      'error' in plugin || !answers(plugin.manifest) || !isOpenToChats(plugin.manifest)
        ? []
        : [{ plugin, projectKey: scopes.get(plugin.pluginKey) }]
    )
    .toSorted((a, b) => (a.plugin.pluginKey < b.plugin.pluginKey ? -1 : 1))
  const [first, ...others] = ready.flatMap(({ plugin, projectKey }) =>
    projectKey && plugin.generation ? [{ plugin, projectKey, generation: plugin.generation }] : []
  )
  if (first) {
    return { status: 'ready', first, others }
  }
  if (ready.some(({ plugin }) => host.activationState(plugin) === 'approved')) {
    return { status: 'unavailable', reason: 'not-granted' }
  }
  if (ready.length > 0) {
    return { status: 'unavailable', reason: 'not-enabled' }
  }
  const manifests = discovered.flatMap((plugin) =>
    'error' in plugin ? (plugin.needsProjectGrants?.manifest ?? []) : plugin.manifest
  )
  const known = manifests.filter(answers)
  return {
    status: 'unavailable',
    reason: known.some(isOpenToChats)
      ? 'not-granted'
      : known.length > 0
        ? 'outdated'
        : 'no-provider'
  }
}

export async function askChatPlugin(
  host: HarnessPluginHost,
  chat: HarnessChat,
  {
    pluginKey,
    generation,
    projectKey
  }: { pluginKey: string; generation: string; projectKey: string },
  name: string,
  input: Record<string, unknown>,
  readOnly: boolean
): Promise<ChatPluginAnswer> {
  if ((await readableScopes(host, chat)).get(pluginKey) !== projectKey) {
    return { status: 'gone', reason: 'not-granted' }
  }
  try {
    const answer = toolResult.parse(
      await runAvatarAction(host, chat.session, {
        version: 1,
        pluginKey,
        projectKey,
        generation,
        name,
        input: z.record(z.string(), z.json()).parse(input),
        readOnly
      })
    )
    return answer.ok
      ? { status: 'ok', value: answer.value }
      : { status: 'failed', code: answer.code }
  } catch (error) {
    const reason = refusedReason(error)
    return reason === 'failed'
      ? { status: 'failed', code: 'plugin_failed' }
      : { status: 'gone', reason }
  }
}
