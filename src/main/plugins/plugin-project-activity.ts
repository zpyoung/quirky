import {
  PROJECT_ACTIVITY_LIMIT,
  projectActivityDecisionsResult,
  projectActivityOpenParams,
  projectActivityOpenResult,
  projectActivityReadParams,
  projectActivitySessionsResult,
  type ProjectActivityDecisions,
  type ProjectActivityOpenResult,
  type ProjectActivitySessions,
  type ProjectActivityWindowTarget
} from '../../shared/plugins/project-activity'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'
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

  constructor({ port, catalog, projectGrants }: ActivityDeps = {}) {
    this.port = port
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
