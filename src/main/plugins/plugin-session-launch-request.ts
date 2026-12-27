import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import type {
  SessionLaunchParams,
  SessionLaunchResult
} from '../../shared/plugins/session-operations'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { isTuiAgentEnabled } from '../../shared/tui-agent-selection'
import type { Store } from '../persistence'
import type { PluginSessionRuntime } from './plugin-session-runtime'
import { reviewedPermissionOption, startsAsReviewed } from './plugin-session-starts'
import { pluginFolderPath, pluginFolderRoot, sessionWorkspace } from './plugin-session-workspaces'

/** What a checked launch of either kind runs, as `agent.launch` takes it. */
export type SessionLaunchRequest = {
  status: 'ready'
  /** What the host resolved the workspace to, for the caller's own admission. */
  workspaceKind: 'worktree' | 'folder' | 'plugin-folder'
  /** The exact canonical folder a plugin-folder launch was approved for, when it has one. */
  canonicalWorkspacePath?: string
  wire: {
    agent: string
    target: { kind: 'existing'; worktree: string }
    presentation: 'background'
    prompt?: { text: string; delivery: 'submit' }
    sessionOptions?: Record<string, string>
    surface?: 'chat' | 'terminal'
    /** The plugin's own folder. */
    cwd?: string
  }
}

export type LaunchRefusal = Extract<SessionLaunchResult, { status: 'refused' }>

export function refused(code: LaunchRefusal['code'], reason: string): LaunchRefusal {
  return { status: 'refused', code, reason: reason.slice(0, 1000) }
}

/** The first message a launch sends its agent. */
export function launchPrompt({
  systemPrompt,
  prompt
}: Pick<SessionLaunchParams, 'systemPrompt' | 'prompt'>): string {
  return [systemPrompt, prompt].filter(Boolean).join('\n\n')
}

/** Works out what a launch with some params runs, or why it cannot be made. */
export function sessionLaunchRequests(
  store: Pick<Store, 'getFolderWorkspaces' | 'getSettings'>,
  host: Pick<PluginSessionRuntime, 'unservedReason'>,
  profileDirectory: string
) {
  return async (
    pluginKey: string,
    params: SessionLaunchParams,
    // An earlier attempt was admitted already and may have started the agent.
    isNew = true
  ): Promise<SessionLaunchRequest | LaunchRefusal> => {
    if (params.continueSessionId) {
      return refused(
        'launch_failed',
        'Continuing an earlier session is not supported; launch without continueSessionId.'
      )
    }
    if (params.hostId?.startsWith('runtime:')) {
      return refused('peer_offline', 'Agents cannot be started on a paired host from here.')
    }
    if (!isTuiAgent(params.agent)) {
      return refused('agent_unavailable', `Unknown agent: ${params.agent}`)
    }
    // The dispatcher already checked the grant; this only tells the id's kind apart.
    const id = params.workspaceId.replace(/^(worktree|folder):/, '')
    const isFolder = store.getFolderWorkspaces().some((folder) => folder.id === id)
    const workspace = sessionWorkspace(pluginKey, params.workspaceId, {
      worktreeIds: isFolder ? [] : [id],
      folderIds: isFolder ? [id] : []
    })
    if (!workspace) {
      return refused('workspace_not_found', 'Workspace not found.')
    }
    const prompt = launchPrompt(params)
    const sessionOptions = {
      ...(params.model ? { model: params.model } : {}),
      ...(params.effort ? { effort: params.effort } : {}),
      ...(params.reviewed ? reviewedPermissionOption(params.agent, params.reviewed) : {})
    }
    const surface = params.reviewed?.surface ?? (params.interactive ? 'terminal' : undefined)
    let cwd: string | undefined
    let canonicalWorkspacePath: string | undefined
    let selector: string
    if (workspace.kind === 'plugin-folder') {
      cwd = pluginFolderPath(profileDirectory, pluginKey, workspace.name)
      if (!existsSync(cwd)) {
        return refused('workspace_not_found', 'Plugin folder not found.')
      }
      // The approved identity is exact: this folder, under the canonical profile root,
      // however the folder or any folder above it was linked afterwards.
      const canonicalProfile = await realpath(profileDirectory).catch(() => null)
      const approved = canonicalProfile
        ? join(pluginFolderRoot(canonicalProfile, pluginKey), workspace.name)
        : null
      const canonicalCwd = await realpath(cwd).catch(() => null)
      if (!approved || canonicalCwd !== approved) {
        return refused('workspace_not_found', 'Plugin folder not found.')
      }
      canonicalWorkspacePath = approved
      // Why floating: a plugin folder is no registered workspace, only a directory to start in.
      selector = `id:${FLOATING_TERMINAL_WORKTREE_ID}`
    } else {
      selector = workspace.kind === 'folder' ? `id:folder:${workspace.id}` : `id:${workspace.id}`
    }
    if (isNew) {
      const settings = store.getSettings()
      if (!isTuiAgentEnabled(params.agent, settings.disabledTuiAgents)) {
        return refused('agent_unavailable', `${params.agent} is turned off in Settings.`)
      }
      if (params.reviewed && !startsAsReviewed(params.agent, params.reviewed, settings)) {
        return refused(
          'agent_unavailable',
          'The permissions this agent starts with changed after they were reviewed.'
        )
      }
    }
    const unserved =
      isNew && workspace.kind !== 'plugin-folder'
        ? await host.unservedReason(
            workspace.kind === 'folder' ? `folder:${workspace.id}` : workspace.id
          )
        : null
    if (unserved) {
      return refused('peer_offline', unserved)
    }
    return {
      status: 'ready',
      workspaceKind: workspace.kind,
      ...(canonicalWorkspacePath ? { canonicalWorkspacePath } : {}),
      wire: {
        agent: params.agent,
        target: { kind: 'existing', worktree: selector },
        presentation: 'background',
        ...(prompt ? { prompt: { text: prompt, delivery: 'submit' } } : {}),
        ...(Object.keys(sessionOptions).length > 0 ? { sessionOptions } : {}),
        ...(surface ? { surface } : {}),
        ...(cwd ? { cwd } : {})
      }
    }
  }
}
