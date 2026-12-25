import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  approvedCatalog,
  currentProjectGrants,
  requireApprovedWorkspace,
  type ProjectGrantsSource,
  type ProjectIdentities
} from './plugin-project-scopes'

/** Checks, on every call, that a plugin may use one contract that reads a project's source. */
export class ProjectSourceAccess {
  constructor(
    private readonly contract: 'sourceSnapshots' | 'languageNavigation',
    private readonly catalog: (() => Promise<ProjectIdentities>) | undefined,
    private readonly projectGrants: ProjectGrantsSource | undefined,
    /** Ends whatever the plugin still holds for a project it lost. */
    private readonly onDenied: (plugin: ValidDiscoveredPlugin, projectKey: string) => void
  ) {}

  private declares({ manifest }: ValidDiscoveredPlugin): boolean {
    return (
      manifest.requires?.[this.contract] === 1 &&
      manifest.requires.projects === 1 &&
      manifest.requires.invocation === 1 &&
      manifest.capabilities.some((c) => c.kind === 'projects:read') &&
      manifest.capabilities.some((c) => c.kind === `${this.contract}:read`)
    )
  }

  /** The owner can withdraw a project while a plugin still runs, so the stored grant counts too. */
  requireGrant(plugin: ValidDiscoveredPlugin, projectKey: string): string[] {
    const { projectGrants } = this
    const granted = projectGrants
      ? (currentProjectGrants(projectGrants)[plugin.pluginKey] ?? [])
      : (plugin.projectScopes ?? [])
    if (
      !this.declares(plugin) ||
      !plugin.projectScopes?.includes(projectKey) ||
      !granted.includes(projectKey)
    ) {
      this.onDenied(plugin, projectKey)
      throw new Error('scope_denied')
    }
    return [...plugin.projectScopes]
  }

  async authorize(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    workspaceId: string,
    check: () => void
  ): Promise<void> {
    check()
    const scopes = this.requireGrant(plugin, projectKey)
    if (!this.catalog) {
      throw new Error('unsupported_contract')
    }
    const identities = await this.catalog().catch(() => {
      throw new Error('catalog_unavailable')
    })
    check()
    this.requireGrant(plugin, projectKey)
    requireApprovedWorkspace(approvedCatalog(identities, scopes), projectKey, workspaceId)
  }
}
