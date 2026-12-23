import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../shared/constants'
import { TUI_AGENT_CONFIG, isTuiAgent } from '../shared/tui-agent-config'
import type { GlobalSettings } from '../shared/global-settings-types'
import { resolveTerminalWorkspacePath } from '../shared/terminal-startup-cwd'
import {
  applyAgentWorkspaceTrust,
  type AgentTrustLaunchContext,
  type AgentTrustSpawnFields
} from './agent-workspace-trust'
import { AGENT_TRUST_KEYED_BY_START_FOLDER } from './execution-host-workspace-trust'

type AgentWorkspaceTrustSetting =
  | Partial<Pick<GlobalSettings, 'agentWorkspaceTrustEnabled'>>
  | null
  | undefined

function isAgentWorkspaceTrustOn(settings: AgentWorkspaceTrustSetting): boolean {
  return settings?.agentWorkspaceTrustEnabled !== false
}

function isPluginFolder(root: string, cwd: string): boolean {
  const parts = relative(root, cwd).split(sep)
  return parts.length === 2 && parts.every((part) => part !== '' && part !== '..')
}

function pluginFolderForTrust(
  cwd: string | undefined,
  dataFile: string | undefined,
  connectionId: string | null
): string | null {
  if (!cwd || !isAbsolute(cwd) || !dataFile) {
    return null
  }
  const root = join(dirname(dataFile), 'plugin-workspaces')
  if (!isPluginFolder(root, cwd)) {
    return null
  }
  if (connectionId) {
    return cwd
  }
  try {
    // symlinks must not turn a plugin folder into trust for an unrelated user folder
    return isPluginFolder(realpathSync(root), realpathSync(cwd)) ? cwd : null
  } catch {
    return null
  }
}

/**
 * The one place Quirky pre-trusts a workspace: every Quirky-started agent PTY passes
 * through a spawn builder with its declared `launchAgent`, which survives setup-script
 * wrapping. Reattaches and restores are skipped so trust is never re-run for them.
 * Structured Codex chats have no PTY and enter below instead. Returns null when there is nothing to write, so other spawns take no extra tick:
 * the builders arbitrate pane-spawn reservation races that a tick can reorder.
 */
export function applyAgentWorkspaceTrustToSpawn(
  args: {
    launchAgent: unknown
    /** Worktree or folder workspace id; its root is the folder the agent is trusted in. */
    worktreeId: string | undefined
    /** The resolved folder the agent starts in; floating terminals have only this. */
    cwd: string | undefined
    store:
      | {
          getFolderWorkspace: (id: string) => { folderPath: string } | undefined
          getDataFile?: () => string
        }
      | undefined
    isFreshLaunch: boolean
    settings: AgentWorkspaceTrustSetting
    spawnOptions: AgentTrustSpawnFields
  } & AgentTrustLaunchContext
): Promise<void> | null {
  if (!args.isFreshLaunch || !isAgentWorkspaceTrustOn(args.settings)) {
    return null
  }
  const preset = isTuiAgent(args.launchAgent)
    ? TUI_AGENT_CONFIG[args.launchAgent].preflightTrust
    : undefined
  if (!preset) {
    return null
  }
  const workspaceRoot = resolveTerminalWorkspacePath(
    args.worktreeId,
    (folderWorkspaceId) => args.store?.getFolderWorkspace(folderWorkspaceId)?.folderPath
  )
  const pluginFolder =
    args.worktreeId === FLOATING_TERMINAL_WORKTREE_ID && !workspaceRoot
      ? pluginFolderForTrust(args.cwd, args.store?.getDataFile?.(), args.connectionId)
      : null
  const workspacePath = AGENT_TRUST_KEYED_BY_START_FOLDER[preset]
    ? args.cwd || workspaceRoot
    : (workspaceRoot ?? pluginFolder)
  if (!workspacePath) {
    return null
  }
  return applyAgentWorkspaceTrust(preset, workspacePath, {
    env: args.env,
    claudeAuth: args.claudeAuth,
    connectionId: args.connectionId
  }).then((fields) => {
    if (fields.agentWorkspaceTrust) {
      args.spawnOptions.agentWorkspaceTrust = fields.agentWorkspaceTrust
    }
  })
}

/**
 * Structured Codex chats are the one agent start with no PTY. Codex's app-server trusts the
 * folder itself only when the chat may write it, so a read-only chat would ignore `.codex` config.
 */
export async function applyStructuredCodexWorkspaceTrust(args: {
  workspacePath: string
  launchEnv: Record<string, string | undefined>
  settings: AgentWorkspaceTrustSetting
}): Promise<void> {
  if (!isAgentWorkspaceTrustOn(args.settings)) {
    return
  }
  await applyAgentWorkspaceTrust('codex', args.workspacePath, {
    env: args.launchEnv,
    claudeAuth: null,
    connectionId: null
  })
}
