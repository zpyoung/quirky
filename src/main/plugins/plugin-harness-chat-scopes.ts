// Which granted project or folder a Pi chat's plugins read for, worked out again for every question.

import { folderWorkspaceKey } from '../../shared/workspace-scope'
import type { HarnessChat } from '../pi/harness-bridge/chat-capabilities'
import type { PluginActionHost } from './plugin-avatar-actions'
import { approvedCatalog, holdsProjectGrant } from './plugin-project-scopes'
import type { PluginServiceOptions } from './plugin-service-options'

/** The parts of the plugin service that answer a chat. */
export type HarnessPluginHost = Omit<PluginActionHost, 'options'> & {
  options: Pick<PluginServiceOptions, 'projectId' | 'projectCatalog' | 'projectGrants'>
}

/** The granted project or folder the chat's workspace belongs to now, for each plugin that reads. */
export async function readableScopes(
  host: HarnessPluginHost,
  { workspace, workspaceKind }: HarnessChat
): Promise<Map<string, string>> {
  await host.whenReady('invocation')
  const scopes = new Map<string, string>()
  const identities = await host.options.projectCatalog?.()
  if (!identities) {
    return scopes
  }
  for (const plugin of host.getDiscovered()) {
    if (
      'error' in plugin ||
      !plugin.manifest.contributes.avatarReadActions?.length ||
      host.activationState(plugin) !== 'approved'
    ) {
      continue
    }
    const scope = plugin.projectScopes?.find((key) => {
      if (!holdsProjectGrant(plugin, key, host.options.projectGrants)) {
        return false
      }
      const { folders, worktrees } = approvedCatalog(identities, [key])
      return workspaceKind === 'folder'
        ? folders.some(({ id }) => folderWorkspaceKey(id) === workspace)
        : worktrees.some(({ id }) => id === workspace)
    })
    if (scope) {
      scopes.set(plugin.pluginKey, scope)
    }
  }
  return scopes
}

/** Why a plugin's answer was refused: the chat may not ask it any more, or it broke. */
export function refusedReason(error: unknown): 'changed' | 'not-granted' | 'failed' {
  const reason = error instanceof Error ? error.message : ''
  if (/^stale_generation\b|generation is no longer available/.test(reason)) {
    return 'changed'
  }
  if (/^scope_denied\b|is not enabled$/.test(reason)) {
    return 'not-granted'
  }
  console.warn('[plugin-harness-chat-scopes] a plugin could not answer a chat', error)
  return 'failed'
}
