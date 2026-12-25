import { applyPluginProjectGrants } from '../../../src/main/plugins/plugin-enablement'
import type { ValidDiscoveredPlugin } from '../../../src/main/plugins/plugin-discovery'
import {
  projectGrantUpdate,
  type ProjectIdentities,
  type ProjectWithdrawals
} from '../../../src/main/plugins/plugin-project-scopes'

export const FOLDER_PROJECT = 'folder:notes'
export const GIT_PROJECT = 'project:service'
export const GIT_WORKTREE = 'service-repo::/work/service'
export const PAIRED_DEVICE = 'paired-client'

/** What the paired device may use, as the app reads it from its environment. */
export const PAIRED_DEVICE_SCOPES = JSON.stringify({
  [PAIRED_DEVICE]: {
    'quirky.pipelines': [GIT_PROJECT],
    'quirky.project-resources': [GIT_PROJECT],
    'quirky.workstreams': [GIT_PROJECT]
  }
})

/** The folder and the Git project that every recovery host serves. */
export const recoveryCatalog: ProjectIdentities = {
  projects: [{ id: 'service', displayName: 'Service', sourceRepoIds: ['service-repo'] }],
  repos: [{ id: 'service-repo', projectGroupId: null }],
  groups: [],
  folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
  worktrees: [{ id: GIT_WORKTREE, repoId: 'service-repo', projectId: 'service' }]
}

/** Which projects the owner lets each plugin use. Like the app's settings, it outlives a host. */
export class RecoveryProjectGrants {
  readonly settings: {
    disabledTuiAgents: []
    pluginProjectGrants: Record<string, string[]>
    pluginProjectWithdrawals: ProjectWithdrawals
  }

  constructor(pluginKeys: string[]) {
    this.settings = {
      disabledTuiAgents: [],
      pluginProjectGrants: Object.fromEntries(
        pluginKeys.map((key) => [key, [FOLDER_PROJECT, GIT_PROJECT]])
      ),
      pluginProjectWithdrawals: {}
    }
  }

  of(pluginKey: string): string[] {
    return this.settings.pluginProjectGrants[pluginKey] ?? []
  }

  /** Saves them the way the owner's dialog or a revoke does, then hands the plugin over with what it has now. */
  async save(
    plugin: ValidDiscoveredPlugin,
    projectKeys: string[],
    publish: (plugin: ValidDiscoveredPlugin) => Promise<void>
  ): Promise<void> {
    const { settings } = this
    const { pluginKey } = plugin
    let current = plugin
    if (projectKeys.length === 0) {
      Object.assign(settings, projectGrantUpdate(settings, pluginKey, []))
      await publish({ ...plugin, projectScopes: [] })
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: saving grants reads only these members of the store.
    const store = {
      getSettings: () => settings,
      updateSettings: (updates: Partial<typeof settings>) => Object.assign(settings, updates),
      getProjects: () => recoveryCatalog.projects,
      getFolderWorkspaces: () => recoveryCatalog.folders
    } as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a plugin without a consent record needs only these members to save its grants.
    const pluginService = {
      options: {},
      whenReady: async () => {},
      getDiscovered: () => [current],
      findValidPlugin: () => current,
      refresh: async () => {
        current = { ...current, projectScopes: this.of(pluginKey) }
        await publish(current)
      }
    } as never
    await applyPluginProjectGrants({ store, pluginService, pluginKey, projectKeys })
  }
}
