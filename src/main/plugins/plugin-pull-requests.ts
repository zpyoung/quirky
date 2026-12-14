import { pullRequestObservation } from '../../shared/plugins/plugin-events'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginWorkerController } from './plugin-worker-controller'
import type { ProjectIdentities } from './plugin-project-scopes'

type Observation = {
  repoId: string
  worktreeId: string
  pr: unknown
  fetchBody: () => Promise<string | null>
}
export type SubscribeToPullRequests = (receive: (event: Observation) => void) => () => void

function projectFor(catalog: ProjectIdentities, { repoId, worktreeId }: Observation) {
  const tree = catalog.worktrees.find((w) => w.id === worktreeId && w.repoId === repoId)
  if (!tree) {
    return
  }
  const owners = catalog.projects.filter(
    (p) => p.sourceRepoIds.includes(repoId) && (!tree.projectId || tree.projectId === p.id)
  )
  if (owners.length === 1) {
    return `project:${owners[0]!.id}`
  }
}

export class ScopedPullRequests {
  private subscribers: ValidDiscoveredPlugin[] = []
  private unsubscribe?: () => void
  private pending = new Map<string, Observation>()
  private running = false
  constructor(
    private subscribe: SubscribeToPullRequests | undefined,
    private catalog: (() => Promise<ProjectIdentities>) | undefined,
    private approved: (plugin: ValidDiscoveredPlugin) => boolean,
    private ensure: PluginWorkerController['ensure'] | undefined
  ) {}
  reconcile(plugins: ValidDiscoveredPlugin[]) {
    this.subscribers = plugins.filter(
      (p) =>
        p.manifest.pluginApi === 2 &&
        p.manifest.capabilities.some((c) => c.kind === 'pullRequests:read') &&
        p.manifest.contributes.events.some((e) => e.on === 'pullRequest.observed')
    )
    if (!this.subscribers.length) {
      this.unsubscribe?.()
      this.unsubscribe = undefined
      this.pending.clear()
    } else if (!this.unsubscribe) {
      this.unsubscribe = this.subscribe?.((event) => {
        if (!this.subscribers.length) {
          return
        }
        // Keep at most one further refresh per worktree while a body fetch is pending.
        this.pending.set(event.worktreeId, event)
        void this.drain()
      })
    }
  }
  private async drain() {
    if (this.running) {
      return
    }
    this.running = true
    try {
      for (const [key, event] of this.pending) {
        this.pending.delete(key)
        await this.deliver(event).catch(() => {
          /* A later refresh can retry without logging private fields. */
        })
      }
    } finally {
      this.running = false
    }
  }
  private async deliver(event: Observation) {
    if (!this.catalog || !this.ensure) {
      return
    }
    const projectKey = projectFor(await this.catalog(), event)
    if (!projectKey) {
      return
    }
    const allowed = (p: ValidDiscoveredPlugin) =>
      this.subscribers.includes(p) && p.projectScopes?.includes(projectKey) && this.approved(p)
    const subscribers = this.subscribers.filter(allowed)
    if (!subscribers.length) {
      return
    }
    const parsed = pullRequestObservation.safeParse({
      projectKey,
      worktreeId: event.worktreeId,
      pr: event.pr,
      body: null
    })
    if (!parsed.success) {
      return
    }
    const body = await event.fetchBody().catch(() => null)
    const payload = {
      ...parsed.data,
      body: typeof body === 'string' && body.length <= 65536 ? body : null
    }
    for (const plugin of subscribers) {
      if (!allowed(plugin)) {
        continue
      }
      const handle = await this.ensure(plugin).catch(() => null)
      if (handle && projectFor(await this.catalog(), event) === projectKey && allowed(plugin)) {
        handle.deliverEvent('pullRequest.observed', payload)
      }
    }
  }
}
