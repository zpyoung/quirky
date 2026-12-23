import { join } from 'node:path'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import { operationFile } from './plugin-operation-file'
import { launchRow } from './plugin-session-launches'
import { sessionWorkspace } from './plugin-session-workspaces'
import type { ToolSourceResolver, VerifyToolAgent } from './plugin-tool-source'
import type { PluginServiceOptions } from './plugin-service-options'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

export type { VerifyToolAgent } from './plugin-tool-source'

/** Builds tool-source verification from current host grants and durable launch receipts. */
export function toolSourceResolver(
  options: Pick<PluginServiceOptions, 'profileDirectory' | 'userDataPath' | 'projectCatalog'>,
  verifyAgent: VerifyToolAgent,
  approvedPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
): ToolSourceResolver {
  return {
    verifyAgent,
    catalog: options.projectCatalog,
    ownedWorkspace: (projectKey, agent) =>
      pluginSessionToolWorkspace(
        options.profileDirectory ?? options.userDataPath,
        projectKey,
        agent,
        (key, project) => approvedPlugin(key)?.projectScopes?.includes(project) ?? false
      )
  }
}

/** Resolves a verified terminal's project-bound plugin folder from the host's launch ledger. */
export async function pluginSessionToolWorkspace(
  profileDirectory: string,
  projectKey: string,
  caller: NonNullable<ReturnType<VerifyToolAgent>>,
  approved: (pluginKey: string, projectKey: string) => boolean
): Promise<string | undefined> {
  if (caller.worktreeId !== FLOATING_TERMINAL_WORKTREE_ID || !caller.paneKey) {
    return undefined
  }
  const rows = await operationFile(
    join(profileDirectory, 'plugin-sessions.json'),
    launchRow
  ).entries()
  const matches = rows
    .map(([, row]) => row)
    .filter(
      (row) =>
        row.projectKey === projectKey &&
        row.hostId === 'local' &&
        row.session?.surface === 'terminal' &&
        (caller.sessionId
          ? row.session.sessionId === caller.sessionId
          : row.session.handle === caller.terminalHandle) &&
        row.session.paneKey === caller.paneKey &&
        row.session.agent === caller.agent &&
        approved(row.pluginKey, projectKey)
    )
  if (matches.length !== 1) {
    return undefined
  }
  const row = matches[0]!
  const workspace = sessionWorkspace(row.pluginKey, row.workspaceId, {
    worktreeIds: [],
    folderIds: []
  })
  return workspace?.kind === 'plugin-folder' ? `folder:${row.workspaceId}` : undefined
}
