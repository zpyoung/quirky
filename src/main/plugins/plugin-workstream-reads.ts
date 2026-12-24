import { z } from 'zod'
import type { RepositoryQuery } from '../../shared/plugins/repository-reviews'
import type { SessionLaunchParams } from '../../shared/plugins/session-operations'
import type { ExecutionSnapshotStateQuery } from '../../shared/plugins/execution-snapshots'
import {
  executionSnapshotReadScope,
  snapshotWorkspaceId
} from '../../shared/plugins/execution-snapshots'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import {
  dispatchScopedExecutionSnapshot,
  type ExecutionSnapshotsPort
} from './plugin-execution-snapshots'
import { sendPluginRequest, type RequestScope } from './plugin-requests'
import type { PluginWorkerController } from './plugin-worker-controller'
import { approvedCatalog, type ProjectIdentities } from './plugin-project-scopes'
import { rawWorkspaceId } from './plugin-session-workspaces'

const member = z.object({
  memberKey: z.string(),
  workspaceId: snapshotWorkspaceId,
  hostId: z.string(),
  kind: z.enum(['git', 'folder'])
})
const snapshot = z.object({
  scopeId: z.string(),
  projectKey: z.string(),
  active: z.boolean(),
  lifecycleEpoch: z.number(),
  membershipRevision: z.number(),
  members: z.array(member).max(64)
})
const acquired = z.object({
  available: z.literal(true),
  result: z.object({
    status: z.literal('acquired'),
    lease: executionSnapshotReadScope.omit({ runId: true }).extend({
      lifecycleEpoch: z.number(),
      membershipRevision: z.number(),
      restricted: z.boolean(),
      expiresAt: z.number()
    }),
    snapshot
  })
})
const request = z.object({
  pluginKey: z.literal('quirky.workstreams'),
  version: z.literal(1),
  projectKey: z.string(),
  name: z.string(),
  input: z.record(z.string(), z.unknown())
})
/** Refuses a scoped read the same way as before, and logs which check refused it so a failed start can be traced. */
function refuseScopedRead(
  check: string,
  consumer: ValidDiscoveredPlugin,
  target: { projectKey: string; workspaceId: string }
): Error {
  console.warn(
    `[plugin-workstream-reads] refused ${consumer.pluginKey} access to ${target.workspaceId} for ${target.projectKey}: ${check}`
  )
  return new Error('scope_denied')
}

type ReadLease = {
  lease: z.infer<typeof acquired>['result']['lease']
  consumerPluginKey: string
  consumerGeneration: string | undefined
  providerGeneration: string | undefined
  runId?: string
}

/** Tracks only scope acquisitions witnessed on the host's authenticated Workstreams request route. */
export class PluginWorkstreamReads {
  private readonly leases = new Map<string, ReadLease>()

  constructor(
    private readonly executionLeases: PluginExecutionLeaseRegistry,
    private readonly ports: {
      catalog?: () => Promise<ProjectIdentities>
      executionSnapshots?: ExecutionSnapshotsPort
      find: (key: string) => ValidDiscoveredPlugin | undefined
      approved: (plugin: ValidDiscoveredPlugin) => boolean
      ensure?: PluginWorkerController['ensure']
    },
    private readonly nowMs: () => number = Date.now
  ) {}

  /** Records scope access only after the normal authenticated provider route succeeds. */
  async send(consumer: ValidDiscoveredPlugin, input: unknown, scope?: RequestScope) {
    const parsed = request.safeParse(input)
    const worker = parsed.success && parsed.data.name === 'scope.startWorker' ? parsed.data : null
    const response = await sendPluginRequest(
      consumer,
      input,
      this.ports.find,
      this.ports.approved,
      this.ports.ensure,
      scope,
      worker
        ? {
            check: () => scope?.check(),
            authorizeSessionLaunch: (params) =>
              this.authorizeWorker(consumer, worker.projectKey, worker.input, params, () =>
                scope?.check()
              )
          }
        : undefined
    )
    this.observe(consumer, this.ports.find('quirky.workstreams'), input, response)
    return response
  }

  /** Dispatches state reads without extending the caller's ordinary project or command grants. */
  dispatch(
    consumer: ValidDiscoveredPlugin,
    method: 'executionSnapshots.readState' | 'executionSnapshots.run',
    input: unknown,
    check: () => void,
    signal: AbortSignal
  ) {
    return dispatchScopedExecutionSnapshot(
      consumer,
      method,
      input,
      this.ports.catalog,
      this.ports.executionSnapshots,
      check,
      signal,
      (query) => this.authorizeQuery(consumer, query, check)
    )
  }

  /** Resolves review inspection only for the repository of a confirmed live run member. */
  async authorizeRepository(
    consumer: ValidDiscoveredPlugin,
    query: RepositoryQuery,
    check: () => void
  ): Promise<RepositoryQuery> {
    if (!query.scope || !this.ports.catalog) {
      throw new Error('scope_denied')
    }
    const resolved = await this.authorizeQuery(
      consumer,
      { projectKey: query.projectKey, ...query.scope },
      check
    )
    const catalog = await this.ports.catalog()
    check()
    const tree = catalog.worktrees.find((w) => `worktree:${w.id}` === resolved.workspaceId)
    if (!tree || tree.repoId !== query.repoId) {
      throw new Error('scope_denied')
    }
    return { ...query, projectKey: resolved.projectKey }
  }

  private getScope(
    consumer: ValidDiscoveredPlugin,
    projectKey: string,
    scopeId: string,
    check: () => void
  ) {
    return sendPluginRequest(
      consumer,
      {
        pluginKey: 'quirky.workstreams',
        name: 'scope.get',
        version: 1,
        projectKey,
        input: { scopeId }
      },
      this.ports.find,
      this.ports.approved,
      this.ports.ensure,
      // membership verification is host-owned, not another worker-requested hop.
      { check }
    )
  }

  private async authorizeQuery(
    consumer: ValidDiscoveredPlugin,
    query: ExecutionSnapshotStateQuery,
    check: () => void
  ) {
    if (!this.ports.catalog) {
      throw new Error('unsupported_contract')
    }
    const current = this.ports.find(consumer.pluginKey)
    if (!current || current.generation !== consumer.generation) {
      throw new Error('stale_generation')
    }
    return this.authorize(
      current,
      this.ports.find('quirky.workstreams'),
      query,
      await this.ports.catalog(),
      (scopeId) => this.getScope(current, query.projectKey, scopeId, check),
      check
    )
  }

  private async authorizeWorker(
    consumer: ValidDiscoveredPlugin,
    projectKey: string,
    input: Record<string, unknown>,
    params: SessionLaunchParams,
    check: () => void
  ): Promise<SessionLaunchParams> {
    const req = z
      .object({
        scopeId: z.string(),
        leaseId: z.string(),
        token: z.string(),
        memberKey: z.string(),
        operationId: z.string(),
        hostId: z.string(),
        expectedEpoch: z.number(),
        expectedMembershipRevision: z.number()
      })
      .parse(input)
    const record = this.leases.get(this.key(projectKey, req.leaseId))
    if (
      !record?.runId ||
      params.projectKey !== projectKey ||
      params.leaseId !== req.leaseId ||
      params.operationId !== `scope-worker:${req.operationId}` ||
      params.hostId !== req.hostId ||
      record.lease.lifecycleEpoch !== req.expectedEpoch ||
      record.lease.membershipRevision !== req.expectedMembershipRevision
    ) {
      throw new Error('scope_denied')
    }
    const live = z
      .object({
        available: z.literal(true),
        result: z.object({ found: z.literal(true), snapshot })
      })
      .parse(await this.getScope(consumer, projectKey, req.scopeId, check)).result.snapshot
    const target = live.members.find((m) => m.memberKey === req.memberKey)
    // workstreams launches with the raw member id it saved, while its snapshot carries the prefixed key.
    if (
      !target ||
      rawWorkspaceId(target.workspaceId) !== rawWorkspaceId(params.workspaceId) ||
      target.hostId !== params.hostId
    ) {
      throw new Error('scope_denied')
    }
    const resolved = await this.authorizeQuery(
      consumer,
      {
        projectKey,
        workspaceId: target.workspaceId,
        hostId: target.hostId,
        scope: { scopeId: req.scopeId, leaseId: req.leaseId, token: req.token, runId: record.runId }
      },
      check
    )
    return { ...params, projectKey: resolved.projectKey, hostId: resolved.hostId }
  }

  private key(projectKey: string, leaseId: string): string {
    return JSON.stringify([projectKey, leaseId])
  }

  private observe(
    consumer: ValidDiscoveredPlugin,
    provider: ValidDiscoveredPlugin | undefined,
    input: unknown,
    response: unknown
  ): void {
    const parsed = request.safeParse(input)
    if (!parsed.success || !provider) {
      return
    }
    const req = parsed.data
    if (req.name === 'scope.release') {
      const released = z
        .object({
          available: z.literal(true),
          result: z.object({
            status: z.enum(['released', 'already_released'])
          })
        })
        .safeParse(response)
      if (released.success && typeof req.input.leaseId === 'string') {
        this.leases.delete(this.key(req.projectKey, req.input.leaseId))
      }
      return
    }
    if (req.name !== 'scope.acquire') {
      return
    }
    const result = acquired.safeParse(response)
    if (!result.success || result.data.result.snapshot.projectKey !== req.projectKey) {
      return
    }
    const value = result.data.result
    if (
      value.lease.scopeId !== value.snapshot.scopeId ||
      value.lease.lifecycleEpoch !== value.snapshot.lifecycleEpoch ||
      value.lease.membershipRevision !== value.snapshot.membershipRevision
    ) {
      return
    }
    const key = this.key(req.projectKey, value.lease.leaseId)
    const prior = this.leases.get(key)
    if (
      prior &&
      (prior.consumerPluginKey !== consumer.pluginKey ||
        prior.consumerGeneration !== consumer.generation ||
        prior.lease.token !== value.lease.token)
    ) {
      return
    }
    this.leases.set(key, {
      lease: value.lease,
      consumerPluginKey: consumer.pluginKey,
      consumerGeneration: consumer.generation,
      providerGeneration: provider.generation,
      ...(prior &&
      prior.consumerGeneration === consumer.generation &&
      prior.lease.token === value.lease.token
        ? { runId: prior.runId }
        : {})
    })
  }

  /** Resolves a member's actual project, without giving the caller access outside this live run. */
  private async authorize(
    consumer: ValidDiscoveredPlugin,
    provider: ValidDiscoveredPlugin | undefined,
    query: ExecutionSnapshotStateQuery,
    catalog: ProjectIdentities,
    getScope: (scopeId: string) => Promise<unknown>,
    check: () => void
  ): Promise<ExecutionSnapshotStateQuery> {
    const scope = query.scope
    if (!scope || !provider) {
      throw refuseScopedRead(scope ? 'workstreams_not_running' : 'no_scope', consumer, query)
    }
    const key = this.key(query.projectKey, scope.leaseId)
    const record = this.leases.get(key)
    if (!record) {
      throw refuseScopedRead('lease_not_witnessed', consumer, query)
    }
    if (
      record.consumerPluginKey !== consumer.pluginKey ||
      record.consumerGeneration !== consumer.generation ||
      record.providerGeneration !== provider.generation
    ) {
      throw refuseScopedRead('plugin_reloaded_since_acquire', consumer, query)
    }
    if (record.lease.expiresAt <= this.nowMs()) {
      throw refuseScopedRead('lease_expired', consumer, query)
    }
    if (
      record.lease.token !== scope.token ||
      record.lease.scopeId !== scope.scopeId ||
      (record.runId !== undefined && record.runId !== scope.runId)
    ) {
      throw refuseScopedRead('lease_mismatch', consumer, query)
    }
    record.runId = scope.runId
    const live = z
      .object({
        available: z.literal(true),
        result: z.object({
          found: z.literal(true),
          snapshot
        })
      })
      .parse(await getScope(scope.scopeId)).result.snapshot
    check()
    const hostLease = this.executionLeases.status(provider.pluginKey, {
      projectKey: query.projectKey,
      leaseId: scope.leaseId
    }).lease
    if (this.leases.get(key) !== record) {
      throw refuseScopedRead('lease_released_during_read', consumer, query)
    }
    if (!hostLease?.active) {
      throw refuseScopedRead('host_lease_inactive', consumer, query)
    }
    // the lease holds raw member ids; the live-member check below still matches the prefixed key and kind.
    const leasedWorkspaceId = rawWorkspaceId(query.workspaceId)
    if (!hostLease.allowedWorkspaceIds.some((id) => rawWorkspaceId(id) === leasedWorkspaceId)) {
      throw refuseScopedRead('outside_host_lease', consumer, query)
    }
    if (!live.active || live.scopeId !== scope.scopeId || live.projectKey !== query.projectKey) {
      throw refuseScopedRead('workstream_inactive', consumer, query)
    }
    if (
      live.lifecycleEpoch !== record.lease.lifecycleEpoch ||
      live.membershipRevision !== record.lease.membershipRevision
    ) {
      throw refuseScopedRead('membership_changed_since_acquire', consumer, query)
    }
    const target = live.members.find((m) => m.workspaceId === query.workspaceId)
    if (!target) {
      throw refuseScopedRead('not_a_member', consumer, query)
    }
    if (query.hostId !== undefined && query.hostId !== target.hostId) {
      throw refuseScopedRead('member_host_mismatch', consumer, query)
    }
    const approved = approvedCatalog(catalog, consumer.projectScopes ?? [])
    let projectKey: string
    if (target.kind === 'folder') {
      if (!approved.folders.some((f) => `folder:${f.id}` === target.workspaceId)) {
        throw refuseScopedRead('folder_not_granted', consumer, query)
      }
      projectKey = target.workspaceId
    } else {
      const tree = approved.worktrees.find((w) => `worktree:${w.id}` === target.workspaceId)
      const owners = approved.projects.filter(
        (p) =>
          tree && (tree.projectId ? p.id === tree.projectId : p.sourceRepoIds.includes(tree.repoId))
      )
      if (owners.length !== 1) {
        throw refuseScopedRead(
          tree ? 'worktree_owner_ambiguous' : 'worktree_not_in_granted_projects',
          consumer,
          query
        )
      }
      projectKey = `project:${owners[0]!.id}`
    }
    return { projectKey, workspaceId: target.workspaceId, hostId: target.hostId }
  }

  revokePlugin(pluginKey: string): void {
    for (const [key, record] of this.leases) {
      if (record.consumerPluginKey === pluginKey || pluginKey === 'quirky.workstreams') {
        this.leases.delete(key)
      }
    }
  }
}
