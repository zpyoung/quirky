import type { PluginCapabilityKind } from '../../shared/plugins/plugin-capabilities'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  approvedCatalog,
  holdsProjectGrant,
  projectOfWorkspace,
  projectWorkspaceIds,
  soleRepoIds,
  type ProjectGrantsSource,
  type ProjectIdentities
} from './plugin-project-scopes'

const SOURCE_CAPABILITIES = {
  sourceSnapshots: 'sourceSnapshots:read',
  fileReferences: 'fileReferences:use',
  languageNavigation: 'languageNavigation:read',
  captures: 'captures:review',
  projectActivity: 'projectActivity:read',
  reviewNotes: 'reviewNotes:add',
  approvedRequirements: 'approvedRequirements:read',
  loopHistory: 'loopHistory:read',
  workEvidence: 'workEvidence:read',
  workspaceTabs: 'workspaceTabs:open'
} as const satisfies Record<string, PluginCapabilityKind>

export type ProjectWorkspaces = {
  workspaceIds: string[]
  /** Repositories that no other project on this host uses. */
  soleRepoIds: string[]
  /** When Quirky made each worktree, because a new one can have the path of a removed one. */
  worktreesMadeAt: ReadonlyMap<string, number>
}

/** Checks, on every call, that a plugin may use one contract that works on a project's source. */
export class ProjectSourceAccess {
  constructor(
    private readonly contract: keyof typeof SOURCE_CAPABILITIES,
    private readonly catalog: (() => Promise<ProjectIdentities>) | undefined,
    private readonly projectGrants: ProjectGrantsSource | undefined,
    /** Ends whatever the plugin still holds for a project it lost. */
    private readonly onDenied?: (plugin: ValidDiscoveredPlugin, projectKey: string) => void
  ) {}

  private declares({ manifest }: ValidDiscoveredPlugin): boolean {
    return (
      manifest.requires?.[this.contract] === 1 &&
      manifest.requires.projects === 1 &&
      manifest.requires.invocation === 1 &&
      manifest.capabilities.some((c) => c.kind === 'projects:read') &&
      manifest.capabilities.some((c) => c.kind === SOURCE_CAPABILITIES[this.contract])
    )
  }

  requireGrant(plugin: ValidDiscoveredPlugin, projectKey: string): string[] {
    if (
      !plugin.projectScopes ||
      !this.declares(plugin) ||
      !holdsProjectGrant(plugin, projectKey, this.projectGrants)
    ) {
      this.onDenied?.(plugin, projectKey)
      throw new Error('scope_denied')
    }
    return [...plugin.projectScopes]
  }

  /** Every project on this host, for a plugin that still has this one when they have been read. */
  async identities(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    check: () => void
  ): Promise<ProjectIdentities> {
    check()
    this.requireGrant(plugin, projectKey)
    if (!this.catalog) {
      throw new Error('unsupported_contract')
    }
    const identities = await this.catalog().catch(() => {
      throw new Error('catalog_unavailable')
    })
    check()
    this.requireGrant(plugin, projectKey)
    return identities
  }

  /** The project's workspaces now, so one that was removed or moved away stops counting at once. */
  async workspaceIds(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    check: () => void
  ): Promise<string[]> {
    return (await this.projectWorkspaces(plugin, projectKey, check)).workspaceIds
  }

  /** As `workspaceIds`, with the repositories whose removed worktrees were surely this project's. */
  async projectWorkspaces(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    check: () => void
  ): Promise<ProjectWorkspaces> {
    const identities = await this.identities(plugin, projectKey, check)
    const scopes = this.requireGrant(plugin, projectKey)
    return {
      workspaceIds: projectWorkspaceIds(approvedCatalog(identities, scopes), projectKey),
      soleRepoIds: soleRepoIds(identities, projectKey),
      worktreesMadeAt: new Map(
        identities.worktrees.flatMap(({ id, createdAt }) =>
          createdAt === undefined ? [] : [[`worktree:${id}`, createdAt]]
        )
      )
    }
  }

  /** The one approved project a workspace belongs to, or null. */
  async projectOf(
    plugin: ValidDiscoveredPlugin,
    workspaceId: string,
    check: () => void
  ): Promise<string | null> {
    check()
    if (!this.catalog) {
      throw new Error('unsupported_contract')
    }
    const identities = await this.catalog().catch(() => {
      throw new Error('catalog_unavailable')
    })
    check()
    const owner = projectOfWorkspace(workspaceId, identities)
    if (!owner || !plugin.projectScopes?.includes(owner)) {
      return null
    }
    this.requireGrant(plugin, owner)
    return owner
  }

  async authorize(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    workspaceId: string,
    check: () => void
  ): Promise<void> {
    if (!(await this.workspaceIds(plugin, projectKey, check)).includes(workspaceId)) {
      throw new Error('scope_denied')
    }
  }
}
