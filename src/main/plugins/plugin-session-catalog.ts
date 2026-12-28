import { homedir } from 'node:os'
import { registeredStructuredAgents } from '../agent-launch/agent-launch-mode'
import { resolveNativeChatSessionOptionDefaults } from '../../shared/native-chat-session-option-defaults'
import {
  nativeChatSkillEngineFor,
  type SharedSkillInventory
} from '../../shared/native-chat-shared-skills'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { WORKSPACE_ON_OTHER_RUNTIME } from '../../shared/preflight-runtime-capabilities'
import type {
  SessionAgentsParams,
  SessionAgentsResult,
  SessionStart
} from '../../shared/plugins/session-operations'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/tui-agent-display-names'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { isTuiAgentEnabled, pickTuiAgent } from '../../shared/tui-agent-selection'
import { z } from 'zod'
import type { Store } from '../persistence'
import type { TuiAgent } from '../../shared/tui-agent'
import { buildSharedSkillInventory } from '../native-chat/shared-skills/shared-skill-inventory'
import {
  sharedSkillEngineHomes,
  sharedSkillEngineView,
  staticSharedSkillChannel
} from '../native-chat/shared-skills/shared-skill-engine-view'
import type { PluginSessionRuntime } from './plugin-session-runtime'
import { agentStarts, structuredChatSupported } from './plugin-session-starts'
import type { ProjectWorkspaces } from './plugin-session-workspaces'
import type { ResolvedSnapshotWorkspace } from './plugin-source-snapshots'

/** Test seams for the catalog's disk scan and workspace resolution; the owner supplies the real ones.
 * `workspacePath` must throw for a workspace on another host: local skills are never evidence
 * for a remote workspace, so the caller refuses instead of scanning this host. */
export type SessionCatalogDeps = {
  buildInventory?: (workspacePath: string | null) => Promise<SharedSkillInventory>
  workspacePath?: (workspaceKey: string) => Promise<string | null>
  homeDir?: string
  structuredAgents?: readonly string[]
}

export type SessionAgentRow = {
  id: TuiAgent
  label: string
  isDefault: boolean
  starts?: SessionStart[]
}

const MAX_SKILLS = 4096

function sortedUnique(names: readonly string[]): string[] {
  return [...new Set(names)].sort((a, b) => a.localeCompare(b)).slice(0, MAX_SKILLS)
}

/**
 * The `details` half of `sessions.agents`: each agent's default model, whether this host can
 * open a structured chat for it in the workspace, and the skills it can load there, beside
 * every skill name on this host for the workspace. Loadable follows the native checker's rule:
 * a structured chat takes every skill its engine view lists (native, delivered, or picked);
 * a terminal agent takes only the ones its engine loads itself. Plugin skills appear as
 * `<plugin>:<name>`, the `displayName` the inventory and launch check share.
 */
export async function addSessionCatalogDetails(input: {
  agents: readonly SessionAgentRow[]
  settings: GlobalSettings
  workspace: string | undefined
  host: { call: PluginSessionRuntime['call'] }
  deps?: SessionCatalogDeps
}): Promise<{
  agents: (SessionAgentRow & {
    defaultModel: string | null
    isStructuredNativeChat: boolean
    skills: string[]
  })[]
  skills: string[]
}> {
  const deps = input.deps ?? {}
  const roster = new Set(deps.structuredAgents ?? registeredStructuredAgents())
  const homeDir = deps.homeDir ?? homedir()
  const workspace = input.workspace
  const workspacePath = workspace ? ((await deps.workspacePath?.(workspace)) ?? null) : null
  const homes = sharedSkillEngineHomes({ homeDir })
  const buildInventory =
    deps.buildInventory ??
    ((path: string | null) =>
      buildSharedSkillInventory({
        homeDir,
        workspacePath: path,
        homes,
        unsharedSkillPaths: input.settings.nativeChatUnsharedSkills ?? [],
        quirkySkillsRoot: null
      }))
  const inventory = await buildInventory(workspacePath)

  const agents = await Promise.all(
    input.agents.map(async (row) => {
      let isStructuredNativeChat = false
      if (roster.has(row.id)) {
        const support = await structuredChatSupported(input.host, row.id, input.workspace)
        // No workspace resolved: the roster answer stands. A workspace the host did not
        // answer for is not evidence a chat opens there.
        isStructuredNativeChat = support ?? input.workspace === undefined
      }
      const defaults = resolveNativeChatSessionOptionDefaults(
        input.settings.nativeChatSessionOptions,
        row.id
      )
      const engine = nativeChatSkillEngineFor(row.id)
      const channel = isStructuredNativeChat ? staticSharedSkillChannel(engine) : 'none'
      const view = sharedSkillEngineView(inventory, engine, channel, homes, workspacePath, homeDir)
      return {
        ...row,
        defaultModel: typeof defaults?.model === 'string' ? defaults.model : null,
        isStructuredNativeChat,
        skills: sortedUnique(
          view.entries
            .filter((entry) => isStructuredNativeChat || entry.state === 'native')
            .map((entry) => entry.skill.displayName)
        )
      }
    })
  )
  return { agents, skills: sortedUnique(inventory.skills.map((skill) => skill.displayName)) }
}

/**
 * The `sessions.agents` listing: detected, enabled agents on the first served workspace of
 * the project, with starts when the plugin reviewed them and catalog details on request.
 */
export function createSessionAgentsLister(deps: {
  store: Pick<Store, 'getSettings'>
  host: PluginSessionRuntime
  resolveSnapshotWorkspace: (workspaceId: string) => Promise<ResolvedSnapshotWorkspace>
  catalogDeps?: SessionCatalogDeps
}) {
  const { store, host, resolveSnapshotWorkspace, catalogDeps } = deps
  return async (
    _pluginKey: string,
    params: SessionAgentsParams,
    scope: ProjectWorkspaces,
    withStarts: boolean
  ): Promise<SessionAgentsResult> => {
    const requested = params.workspaceId?.replace(/^(worktree|folder):/, '')
    const candidates = [
      ...scope.worktreeIds.map((id) => ({ id, key: id })),
      ...scope.folderIds.map((id) => ({ id, key: `folder:${id}` }))
    ].filter((candidate) => !requested || candidate.id === requested)
    // A project can span hosts, so without a named workspace any served one answers.
    let workspace: string | undefined
    let unserved: string | null = null
    for (const candidate of candidates) {
      const reason = await host.unservedReason(candidate.key)
      if (!reason) {
        workspace = candidate.key
        break
      }
      unserved ??= reason
    }
    if (!workspace && unserved) {
      throw new Error(unserved)
    }
    const response = await host.call(
      'preflight.detectAgents',
      workspace ? { worktreeId: workspace } : {}
    )
    if (!response.ok) {
      throw new Error(response.message)
    }
    const settings = store.getSettings()
    const detected = z
      .array(z.string())
      .parse(response.result)
      .filter(isTuiAgent)
      .filter((agent) => isTuiAgentEnabled(agent, settings.disabledTuiAgents))
    const preferred = pickTuiAgent(settings.defaultTuiAgent, detected, settings.disabledTuiAgents)
    const agents = detected.slice(0, 100).map((id) => ({
      id,
      label: TUI_AGENT_DISPLAY_NAMES[id],
      isDefault: id === preferred
    }))
    const rows = withStarts
      ? await Promise.all(
          agents.map(async (row) => ({
            ...row,
            starts: await agentStarts(host, row.id, workspace, settings)
          }))
        )
      : agents
    if (!params.details) {
      return { agents: rows }
    }
    return await addSessionCatalogDetails({
      agents: rows,
      settings,
      workspace,
      host,
      deps: {
        ...catalogDeps,
        workspacePath:
          catalogDeps?.workspacePath ??
          (async (key: string) => {
            const resolved = await resolveSnapshotWorkspace(
              key.startsWith('folder:') ? key : `worktree:${key}`
            )
            // Another host's skills are not this host's to list; refuse as the
            // unserved-workspace path above does, never substitute local evidence.
            if (resolved?.remote) {
              throw new Error(WORKSPACE_ON_OTHER_RUNTIME)
            }
            return resolved?.path ?? null
          })
      }
    })
  }
}
