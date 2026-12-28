import {
  PROJECT_ACTIVITY_LIMIT,
  agentSessionOpenParams,
  projectActivityDecisionsResult,
  projectActivityOpenParams,
  projectActivityOpenResult,
  projectActivityReadParams,
  projectActivitySessionsResult,
  type ProjectActivityDecisions,
  type ProjectActivityOpenResult,
  type ProjectActivitySessions,
  type AgentSessionOpenTarget,
  type ProjectActivityWindowTarget
} from '../../shared/plugins/project-activity'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  approvedCatalog,
  holdsProjectGrant,
  projectWorkspaceIds,
  type ProjectGrantsSource,
  type ProjectIdentities
} from './plugin-project-scopes'
import { ProjectSourceAccess } from './plugin-project-source-access'

export type ProjectActivityMethod =
  | 'projectActivity.sessions'
  | 'projectActivity.decisions'
  | 'projectActivity.open'

export type ActiveSession = ProjectActivitySessions['sessions'][number] & {
  target: Extract<ProjectActivityWindowTarget, { kind: 'session' }>
}
export type PendingDecision = ProjectActivityDecisions['decisions'][number] & {
  /** The project a plugin asked for, or the workspace key the question came from. */
  place: { projectKey: string } | { workspaceId: string | null }
}

export type ProjectActivityPort = {
  /** Agents running in these workspaces, by `worktree:` or `folder:` key. */
  sessions: (workspaceIds: string[]) => Promise<ActiveSession[]>
  /** Sessions this plugin itself launched, receipt-matched, including in its own folders. */
  launchedSessions?: (
    pluginKey: string,
    projectKey: string,
    workspaceIds: string[]
  ) => Promise<ActiveSession[]>
  /** Everything on this host that waits for the owner now, oldest first. */
  decisions: () => PendingDecision[]
  /** False when there is no window to show it in. */
  show: (target: ProjectActivityWindowTarget) => boolean
}

type ActivityDeps = {
  port?: ProjectActivityPort
  catalog?: () => Promise<ProjectIdentities>
  projectGrants?: ProjectGrantsSource
}

/**
 * Tells a plugin what is going on in one approved project and shows it where it belongs. It keeps
 * nothing and answers nothing: a decision is only ever made on the surface that asked.
 */
export class PluginProjectActivity {
  private readonly access: ProjectSourceAccess
  private readonly port: ProjectActivityPort | undefined
  private readonly catalog: ActivityDeps['catalog']
  private readonly projectGrants: ProjectGrantsSource | undefined

  constructor({ port, catalog, projectGrants }: ActivityDeps = {}) {
    this.port = port
    this.catalog = catalog
    this.projectGrants = projectGrants
    this.access = new ProjectSourceAccess('projectActivity', catalog, projectGrants)
  }

  async dispatch(
    plugin: ValidDiscoveredPlugin,
    method: ProjectActivityMethod,
    input: unknown,
    check: () => void
  ) {
    const { port } = this
    if (!port) {
      throw new Error('unsupported_contract')
    }
    switch (method) {
      case 'projectActivity.sessions': {
        const { projectKey } = projectActivityReadParams.parse(input)
        const sessions = await this.sessionsIn(plugin, port, projectKey, check)
        return projectActivitySessionsResult.parse({
          sessions: sessions
            .slice(0, PROJECT_ACTIVITY_LIMIT)
            .map(({ target: _target, ...row }) => row),
          total: sessions.length
        })
      }
      case 'projectActivity.decisions': {
        const { projectKey } = projectActivityReadParams.parse(input)
        const decisions = await this.decisionsIn(plugin, port, projectKey, check)
        return projectActivityDecisionsResult.parse({
          decisions: decisions
            .slice(0, PROJECT_ACTIVITY_LIMIT)
            .map(({ place: _place, ...row }) => row),
          total: decisions.length
        })
      }
      case 'projectActivity.open': {
        const { projectKey, item } = projectActivityOpenParams.parse(input)
        const target =
          item.kind === 'session'
            ? (await this.sessionsIn(plugin, port, projectKey, check)).find(
                ({ id }) => id === item.id
              )?.target
            : (await this.decisionsIn(plugin, port, projectKey, check)).some(
                  ({ id }) => id === item.id
                )
              ? ({ kind: 'decision', itemId: item.id } as const)
              : undefined
        const result: ProjectActivityOpenResult['result'] = !target
          ? 'missing'
          : port.show(target)
            ? 'opened'
            : 'unavailable'
        return projectActivityOpenResult.parse({ result })
      }
    }
  }

  /**
   * Opens one open session for a mounted panel, on the user's click. The panel names only its
   * project and the session; where it lives never leaves the host. Needs no worker
   * projectActivity declaration: the panel binding and the project grant are the authority.
   */
  async openAgentSessionForPanel(
    plugin: ValidDiscoveredPlugin,
    target: AgentSessionOpenTarget
  ): Promise<boolean> {
    const { port } = this
    if (!port) {
      return false
    }
    const { projectKey, sessionId } = agentSessionOpenParams.parse(target)
    const workspaceIds = await this.grantedWorkspaceIds(plugin, projectKey)
    if (!workspaceIds) {
      return false
    }
    let found =
      workspaceIds.length > 0
        ? (await port.sessions(workspaceIds)).find((session) => session.id === sessionId)
        : undefined
    let launched = false
    if (!found && port.launchedSessions) {
      found = (await port.launchedSessions(plugin.pluginKey, projectKey, workspaceIds)).find(
        (session) => session.id === sessionId
      )
      launched = found !== undefined
    }
    if (!found) {
      return false
    }
    // The grant can be taken while listing; check before showing anything.
    const stillGranted = await this.grantedWorkspaceIds(plugin, projectKey)
    if (!stillGranted) {
      return false
    }
    if (!launched) {
      const granted = new Set(stillGranted)
      const { workspaceId } = found.target
      if (!granted.has(workspaceId) && !granted.has(`worktree:${workspaceId}`)) {
        return false
      }
    }
    return port.show(found.target)
  }

  /** The project's workspaces while the plugin holds its grant, or null when it does not. */
  private async grantedWorkspaceIds(
    plugin: ValidDiscoveredPlugin,
    projectKey: string
  ): Promise<string[] | null> {
    if (!holdsProjectGrant(plugin, projectKey, this.projectGrants) || !this.catalog) {
      return null
    }
    const identities = await this.catalog().catch(() => null)
    if (!identities || !holdsProjectGrant(plugin, projectKey, this.projectGrants)) {
      return null
    }
    return projectWorkspaceIds(approvedCatalog(identities, plugin.projectScopes ?? []), projectKey)
  }

  /** Every call checks the grant itself, so there is nothing to end. */
  revokePlugin(_pluginKey: string): void {}

  private async sessionsIn(
    plugin: ValidDiscoveredPlugin,
    port: ProjectActivityPort,
    projectKey: string,
    check: () => void
  ): Promise<ActiveSession[]> {
    const workspaceIds = await this.access.workspaceIds(plugin, projectKey, check)
    const sessions = workspaceIds.length > 0 ? await port.sessions(workspaceIds) : []
    // Listing asks each terminal, in which time the project can be taken away.
    await this.access.workspaceIds(plugin, projectKey, check)
    return sessions
  }

  private async decisionsIn(
    plugin: ValidDiscoveredPlugin,
    port: ProjectActivityPort,
    projectKey: string,
    check: () => void
  ): Promise<PendingDecision[]> {
    const granted = new Set(await this.access.workspaceIds(plugin, projectKey, check))
    return port
      .decisions()
      .filter(({ place }) =>
        'projectKey' in place
          ? place.projectKey === projectKey
          : place.workspaceId !== null && granted.has(place.workspaceId)
      )
  }
}
