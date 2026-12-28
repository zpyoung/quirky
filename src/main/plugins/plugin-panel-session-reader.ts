import { join } from 'node:path'
import type { ProjectActivityWindowTarget } from '../../shared/plugins/project-activity'
import type { Store } from '../persistence'
import { operationFile } from './plugin-operation-file'
import type { ActiveSession } from './plugin-project-activity'
import {
  openSessions,
  readTerminals,
  type OpenSession,
  type SessionTerminal
} from './plugin-session-inventory'
import { launchRow } from './plugin-session-launches'
import { PluginSessionReceipts } from './plugin-session-receipt'
import type { PluginChatSession, PluginSessionRuntime } from './plugin-session-runtime'
import {
  rawWorkspaceId,
  sessionWorkspace,
  type ProjectWorkspaces
} from './plugin-session-workspaces'

type PanelSessionTarget = Extract<ProjectActivityWindowTarget, { kind: 'session' }>

/** The workspace a pane actually sits in: folder workspaces keep their key, the rest go raw. */
function paneWorkspaceId(workspaceId: string, scope: ProjectWorkspaces): string {
  const raw = rawWorkspaceId(workspaceId)
  return scope.folderIds.includes(raw) ? `folder:${raw}` : raw
}

/**
 * Where a receipt-matched launch is shown, from the pane itself — never from the launch's
 * workspace name. A plugin folder is no registered workspace; its panes sit on the floating
 * workspace. A pane-less or vanished pane answers null, so nothing is guessed at.
 */
export function panelLaunchTarget(
  session: OpenSession,
  terminals: readonly SessionTerminal[],
  chats: readonly PluginChatSession[],
  scope: ProjectWorkspaces
): PanelSessionTarget | null {
  const { row, pane } = session
  if (pane === 'chat') {
    const chat = chats.find((candidate) => candidate.sessionId === row.sessionId)
    return chat
      ? {
          kind: 'session',
          workspaceId: paneWorkspaceId(chat.workspaceId, scope),
          surface: { kind: 'chat', sessionId: row.sessionId }
        }
      : null
  }
  if (!pane) {
    return null
  }
  const terminal = terminals.find(
    (candidate) => candidate.tabId === pane.tabId && candidate.leafId === pane.leafId
  )
  return terminal
    ? {
        kind: 'session',
        workspaceId: paneWorkspaceId(terminal.worktreeId, scope),
        surface: { kind: 'terminal', tabId: pane.tabId, leafId: pane.leafId }
      }
    : null
}

/**
 * Sessions one plugin launched under a project, matched through this host's own launch
 * ledger and receipts and live now. The ledger is read fresh on every call, so a launch
 * recorded since this process started is found, and a stopped or ended one is not.
 */
export async function launchedPanelSessions(
  host: PluginSessionRuntime,
  store: Store,
  profileDirectory: string,
  pluginKey: string,
  projectKey: string,
  scope: ProjectWorkspaces
): Promise<ActiveSession[]> {
  const launches = operationFile(join(profileDirectory, 'plugin-sessions.json'), launchRow)
  const rows = (await launches.entries())
    .map(([, row]) => row)
    .filter((row) => row.pluginKey === pluginKey && row.projectKey === projectKey)
  if (rows.length === 0) {
    return []
  }
  const receipts = new PluginSessionReceipts(profileDirectory, launches, host)
  const found = await receipts.found(rows)
  const [opened, terminals, chats] = await Promise.all([
    openSessions(host, store, scope, found, profileDirectory),
    readTerminals(host).catch(() => []),
    host.chats().catch(() => [])
  ])
  const result: ActiveSession[] = []
  for (const session of opened) {
    // Only sessions this plugin launched, in a folder it owns or a workspace the project grants.
    if (!sessionWorkspace(pluginKey, session.row.workspaceId, scope)) {
      continue
    }
    const target = panelLaunchTarget(session, terminals, chats, scope)
    if (!target) {
      continue
    }
    const { row } = session
    result.push({
      id: row.sessionId,
      title: row.title.slice(0, 300) || 'Agent',
      agent: row.agent,
      workspaceName: row.workspaceName,
      state: session.offline ? 'unknown' : row.state,
      target
    })
  }
  return result
}
