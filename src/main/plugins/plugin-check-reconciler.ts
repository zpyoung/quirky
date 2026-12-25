import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  checkWaitParams,
  type CheckUnsupportedReason
} from '../../shared/plugins/plugin-check-contract'
import type { CheckBinding, CheckRun, CheckRunObservation } from './plugin-check-identity'
import {
  dueCheckWork,
  type CheckWorkspaceState,
  type PendingCheckDelivery
} from './plugin-check-delivery'
import type { CheckQuery, FoundCheck } from './plugin-check-providers'
import { approvedCatalog, projectWorkspace, type ProjectIdentities } from './plugin-project-scopes'
import type { WorkflowIdentity } from './plugin-workflow-store'

export type CheckRunsPort = {
  readWorkspace(query: {
    projectKey: string
    workspaceId: string
  }): Promise<CheckWorkspaceState | { state: 'folder' }>
  findCheck(repoId: string, query: CheckQuery): Promise<FoundCheck>
  readRun(run: CheckRun): Promise<CheckRunObservation>
}
type Follower = { identity: WorkflowIdentity; plugin: ValidDiscoveredPlugin }
type Store = (identity: WorkflowIdentity, method: string, input: unknown) => Promise<unknown>

const unsupported = (reason: CheckUnsupportedReason) => ({ state: 'unsupported' as const, reason })

/** Follows existing checks for parked jobs. Its port can read a provider but not change one. */
export class CheckWaitReconciler {
  private running = false
  constructor(
    private readonly store: Store,
    private readonly port: CheckRunsPort | undefined,
    private readonly catalog: (() => Promise<ProjectIdentities>) | undefined
  ) {}

  private async workspace(plugin: ValidDiscoveredPlugin, projectKey: string, workspaceId: string) {
    if (!this.catalog || !plugin.projectScopes?.includes(projectKey)) {
      throw new Error('scope_denied')
    }
    return projectWorkspace(
      approvedCatalog(await this.catalog(), plugin.projectScopes),
      projectKey,
      workspaceId
    )
  }

  /** Verifies the check with the host's own reads, then parks the job in one transaction. */
  async wait({ identity, plugin }: Follower, input: unknown, check: () => void) {
    const request = checkWaitParams.parse(input)
    const { port } = this
    if (!port) {
      throw new Error('unsupported_contract')
    }
    const { workspaceId, revision, runId } = request
    const { projectKey } = request.wait
    const member = await this.workspace(plugin, projectKey, workspaceId)
    check()
    if (!member) {
      throw new Error('scope_denied')
    }
    if (member.kind === 'folder') {
      return unsupported('folder_without_revision')
    }
    const workspace = await port.readWorkspace({ projectKey, workspaceId })
    check()
    if (workspace.state === 'folder') {
      return unsupported('folder_without_revision')
    }
    if (workspace.state === 'unavailable') {
      return unsupported(
        workspace.reason === 'peer_unsupported' ? 'remote_workspace' : 'workspace_unavailable'
      )
    }
    if (workspace.head !== revision) {
      return unsupported('revision_mismatch')
    }
    if (!workspace.clean) {
      return unsupported('uncommitted_changes')
    }
    if (workspace.published && workspace.published !== revision) {
      return unsupported('revision_not_published')
    }
    const found = await port
      .findCheck(member.repoId, { revision, check: request.check, ...(runId ? { runId } : {}) })
      .catch(() => unsupported('provider_unavailable'))
    check()
    if (found.state === 'unsupported') {
      return found
    }
    const binding: CheckBinding = {
      run: found.run,
      workspaceId,
      check: request.check,
      checkRunId: found.seen.id,
      attempt: found.seen.attempt,
      revision
    }
    return this.store(identity, 'checkWaits.open', { request, binding })
  }

  /**
   * One pass over every plugin, so waits on the same run share one provider read. A version that no
   * longer asks for checks gets no more reads, but a wake it is already owed is still verified.
   */
  async pass(plugins: Follower[]) {
    const { port } = this
    const followers = plugins.filter(({ identity }) => identity.handlers.length > 0)
    if (this.running || !port || !followers.length) {
      return
    }
    this.running = true
    try {
      const due = await Promise.all(
        followers.map(async (follower) => ({
          follower,
          // One plugin's failed store call must not stop the others.
          work: await this.store(follower.identity, 'checkWaits.due', {})
            .then((value) => dueCheckWork.parse(value))
            .catch(() => null)
        }))
      )
      for (const { follower, work } of due) {
        for (const delivery of work?.deliveries ?? []) {
          await this.deliver(follower, delivery, port).catch(() =>
            // Saved as held, or the same workspace would be read again on every tick.
            this.store(follower.identity, 'checkWaits.deliver', {
              key: delivery.key,
              workspace: { state: 'unavailable', reason: 'workspace_check_failed' }
            }).catch(() => {})
          )
        }
      }
      const readers = followers.filter(({ identity }) => identity.checks)
      const runs = new Map(
        due
          .flatMap(({ follower, work }) => (follower.identity.checks ? (work?.reads ?? []) : []))
          .map((run) => [JSON.stringify(run), run])
      )
      for (const run of runs.values()) {
        const observation = await port.readRun(run).catch((): CheckRunObservation => ({
          state: 'unavailable',
          reason: 'provider_unavailable'
        }))
        for (const { identity } of readers) {
          await this.store(identity, 'checkWaits.observe', { run, observation }).catch(() =>
            this.store(identity, 'checkWaits.observe', {
              run,
              observation: { state: 'unavailable', reason: 'result_unreadable' }
            }).catch(() => {})
          )
        }
      }
    } finally {
      this.running = false
    }
  }

  private async deliver(
    { identity, plugin }: Follower,
    { key, workspaceId }: PendingCheckDelivery,
    port: CheckRunsPort
  ) {
    const member = await this.workspace(plugin, key.projectKey, workspaceId)
    const workspace: CheckWorkspaceState | { state: 'folder' } = member
      ? await port.readWorkspace({ projectKey: key.projectKey, workspaceId })
      : { state: 'unavailable', reason: 'workspace_not_found' }
    await this.store(identity, 'checkWaits.deliver', {
      key,
      workspace:
        workspace.state === 'folder'
          ? { state: 'unavailable', reason: 'folder_without_revision' }
          : workspace
    })
  }
}
