import type { PluginCapabilityKind } from '../../shared/plugins/plugin-capabilities'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  approvedCatalog,
  holdsProjectGrant,
  projectWorkspaceIds,
  type ProjectGrantsSource,
  type ProjectIdentities
} from './plugin-project-scopes'

const SOURCE_CAPABILITIES = {
  sourceSnapshots: 'sourceSnapshots:read',
  fileReferences: 'fileReferences:use',
  languageNavigation: 'languageNavigation:read',
  captures: 'captures:review',
  projectActivity: 'projectActivity:read',
  reviewNotes: 'reviewNotes:add'
} as const satisfies Record<string, PluginCapabilityKind>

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

  /** The project's workspaces now, so one that was removed or moved away stops counting at once. */
  async workspaceIds(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    check: () => void
  ): Promise<string[]> {
    check()
    this.requireGrant(plugin, projectKey)
    if (!this.catalog) {
      throw new Error('unsupported_contract')
    }
    const identities = await this.catalog().catch(() => {
      throw new Error('catalog_unavailable')
    })
    check()
    const scopes = this.requireGrant(plugin, projectKey)
    return projectWorkspaceIds(approvedCatalog(identities, scopes), projectKey)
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
    const approved = approvedCatalog(identities, plugin.projectScopes ?? [])
    const owners = approved.approved.filter((key) =>
      projectWorkspaceIds(approved, key).includes(workspaceId)
    )
    const [owner] = owners
    if (!owner || owners.length > 1) {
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
