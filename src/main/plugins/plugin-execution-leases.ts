import type {
  ExecutionLeaseAcquireParams,
  ExecutionLeaseAcquireResult,
  ExecutionLeaseReleaseParams,
  ExecutionLeaseReleaseResult,
  ExecutionLeaseSnapshot,
  ExecutionLeaseStatusParams,
  ExecutionLeaseStatusResult,
  ExecutionLeaseUpdateParams,
  ExecutionLeaseUpdateResult
} from '../../shared/plugins/execution-leases'
import {
  executionLeaseAcquireParams,
  executionLeaseAcquireResult,
  executionLeaseReleaseParams,
  executionLeaseReleaseResult,
  executionLeaseStatusParams,
  executionLeaseStatusResult,
  executionLeaseUpdateParams,
  executionLeaseUpdateResult
} from '../../shared/plugins/execution-leases'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { rawWorkspaceId } from './plugin-session-workspaces'

type StoredLease = {
  pluginKey: string
  generation: string
  operationId: string
  leaseId: string
  projectKey: string
  allowedWorkspaceIds: Set<string>
  maxConcurrentWorkers: number
  allowExpansion: boolean
  expiresAt: number
  sessions: Set<string>
}

export type ExecutionLeaseMethod =
  | 'executionLeases.acquire'
  | 'executionLeases.update'
  | 'executionLeases.release'
  | 'executionLeases.status'

/**
 * Host-owned registry for generic workspace boundary and concurrency leases.
 * Enforces exclusivity, membership boundaries, worker caps, TTL expiry, and generation fencing
 * even when a plugin worker crashes or reloads.
 */
export class PluginExecutionLeaseRegistry {
  private readonly leases = new Map<string, StoredLease>()
  private readonly workspaceHolders = new Map<string, string>()
  private readonly sessionToLease = new Map<string, string>()

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

  private key(pluginKey: string, leaseId: string): string {
    return `${pluginKey}:${leaseId}`
  }

  private pruneExpired(): void {
    const now = this.nowMs()
    for (const [k, lease] of this.leases.entries()) {
      if (lease.expiresAt <= now) {
        this.deleteLease(k, lease)
      }
    }
  }

  private deleteLease(k: string, lease: StoredLease): void {
    this.leases.delete(k)
    for (const wsId of lease.allowedWorkspaceIds) {
      if (this.workspaceHolders.get(wsId) === k) {
        this.workspaceHolders.delete(wsId)
      }
    }
    for (const sid of lease.sessions) {
      if (this.sessionToLease.get(sid) === k) {
        this.sessionToLease.delete(sid)
      }
    }
  }

  private snapshot(lease: StoredLease): ExecutionLeaseSnapshot {
    return {
      leaseId: lease.leaseId,
      projectKey: lease.projectKey,
      active: lease.expiresAt > this.nowMs(),
      allowedWorkspaceIds: [...lease.allowedWorkspaceIds],
      maxConcurrentWorkers: lease.maxConcurrentWorkers,
      activeWorkers: lease.sessions.size,
      allowExpansion: lease.allowExpansion,
      expiresAt: lease.expiresAt
    }
  }

  acquire(
    pluginKey: string,
    generation: string,
    params: ExecutionLeaseAcquireParams
  ): ExecutionLeaseAcquireResult {
    this.pruneExpired()
    const k = this.key(pluginKey, params.leaseId)
    const existing = this.leases.get(k)
    if (existing && existing.operationId === params.operationId) {
      return { status: 'acquired', lease: this.snapshot(existing) }
    }
    for (const wsId of params.allowedWorkspaceIds) {
      const holder = this.workspaceHolders.get(wsId)
      if (holder && holder !== k) {
        return {
          status: 'refused',
          code: 'workspace_claimed',
          reason: `Workspace ${wsId} is already claimed by another active execution lease.`
        }
      }
    }
    const lease: StoredLease = {
      pluginKey,
      generation,
      operationId: params.operationId,
      leaseId: params.leaseId,
      projectKey: params.projectKey,
      allowedWorkspaceIds: new Set(params.allowedWorkspaceIds),
      maxConcurrentWorkers: params.maxConcurrentWorkers,
      allowExpansion: params.allowExpansion,
      expiresAt: this.nowMs() + params.ttlMs,
      sessions: existing ? new Set(existing.sessions) : new Set()
    }
    if (existing) {
      this.deleteLease(k, existing)
    }
    this.leases.set(k, lease)
    for (const wsId of lease.allowedWorkspaceIds) {
      this.workspaceHolders.set(wsId, k)
    }
    for (const sid of lease.sessions) {
      this.sessionToLease.set(sid, k)
    }
    return { status: 'acquired', lease: this.snapshot(lease) }
  }

  update(
    pluginKey: string,
    generation: string,
    params: ExecutionLeaseUpdateParams
  ): ExecutionLeaseUpdateResult {
    this.pruneExpired()
    const k = this.key(pluginKey, params.leaseId)
    const lease = this.leases.get(k)
    if (!lease || lease.projectKey !== params.projectKey) {
      return {
        status: 'refused',
        code: 'not_found',
        reason: `Execution lease ${params.leaseId} is not active.`
      }
    }
    const nextSet = new Set(params.allowedWorkspaceIds)
    if (!lease.allowExpansion) {
      for (const wsId of nextSet) {
        if (!lease.allowedWorkspaceIds.has(wsId)) {
          return {
            status: 'refused',
            code: 'expansion_forbidden',
            reason: `Restricted lease ${params.leaseId} cannot expand to workspace ${wsId}.`
          }
        }
      }
    }
    for (const wsId of nextSet) {
      const holder = this.workspaceHolders.get(wsId)
      if (holder && holder !== k) {
        return {
          status: 'refused',
          code: 'workspace_claimed',
          reason: `Workspace ${wsId} is already claimed by another active execution lease.`
        }
      }
    }
    for (const prevWsId of lease.allowedWorkspaceIds) {
      if (!nextSet.has(prevWsId) && this.workspaceHolders.get(prevWsId) === k) {
        this.workspaceHolders.delete(prevWsId)
      }
    }
    lease.generation = generation
    lease.allowedWorkspaceIds = nextSet
    lease.maxConcurrentWorkers = params.maxConcurrentWorkers
    lease.expiresAt = this.nowMs() + params.ttlMs
    for (const wsId of nextSet) {
      this.workspaceHolders.set(wsId, k)
    }
    return { status: 'updated', lease: this.snapshot(lease) }
  }

  release(pluginKey: string, params: ExecutionLeaseReleaseParams): ExecutionLeaseReleaseResult {
    this.pruneExpired()
    const k = this.key(pluginKey, params.leaseId)
    const lease = this.leases.get(k)
    if (!lease || lease.projectKey !== params.projectKey) {
      return { released: false }
    }
    this.deleteLease(k, lease)
    return { released: true }
  }

  status(pluginKey: string, params: ExecutionLeaseStatusParams): ExecutionLeaseStatusResult {
    this.pruneExpired()
    const lease = this.leases.get(this.key(pluginKey, params.leaseId))
    if (!lease || lease.projectKey !== params.projectKey) {
      return { lease: null }
    }
    return { lease: this.snapshot(lease) }
  }

  /** Whether any live lease covers this workspace, whichever way either ID is spelled. */
  holdsWorkspace(workspaceId: string): boolean {
    this.pruneExpired()
    const wanted = rawWorkspaceId(workspaceId)
    return [...this.workspaceHolders.keys()].some((id) => rawWorkspaceId(id) === wanted)
  }

  authorizeWorkerStart(
    pluginKey: string,
    generation: string,
    projectKey: string,
    leaseId: string,
    workspaceId: string,
    alreadyStarted = false
  ): { ok: true } | { ok: false; code: 'lease_denied' | 'worker_cap_reached'; reason: string } {
    this.pruneExpired()
    const lease = this.leases.get(this.key(pluginKey, leaseId))
    if (!lease || lease.projectKey !== projectKey || lease.generation !== generation) {
      return {
        ok: false,
        code: 'lease_denied',
        reason: `Execution lease ${leaseId} is missing, expired, or stale.`
      }
    }
    if (!lease.allowedWorkspaceIds.has(workspaceId)) {
      return {
        ok: false,
        code: 'lease_denied',
        reason: `Workspace ${workspaceId} is outside execution lease ${leaseId}.`
      }
    }
    // a replay of a recorded launch starts nothing, so it takes no new worker slot.
    if (!alreadyStarted && lease.sessions.size >= lease.maxConcurrentWorkers) {
      return {
        ok: false,
        code: 'worker_cap_reached',
        reason: `Execution lease ${leaseId} reached its limit of ${lease.maxConcurrentWorkers} concurrent workers.`
      }
    }
    return { ok: true }
  }

  trackWorkerSession(pluginKey: string, leaseId: string, sessionId: string): void {
    const k = this.key(pluginKey, leaseId)
    const lease = this.leases.get(k)
    if (!lease) {
      return
    }
    lease.sessions.add(sessionId)
    this.sessionToLease.set(sessionId, k)
  }

  isWorkerSession(pluginKey: string, leaseId: string, sessionId: string): boolean {
    return this.sessionToLease.get(sessionId) === this.key(pluginKey, leaseId)
  }

  untrackWorkerSession(sessionId: string): void {
    const k = this.sessionToLease.get(sessionId)
    if (!k) {
      return
    }
    this.sessionToLease.delete(sessionId)
    this.leases.get(k)?.sessions.delete(sessionId)
  }

  /** Revokes leases owned by a plugin when it is disabled or reloaded. */
  revokePlugin(pluginKey: string): void {
    for (const [k, lease] of this.leases.entries()) {
      if (lease.pluginKey === pluginKey) {
        this.deleteLease(k, lease)
      }
    }
  }
}

export function hasLeaseGrant(plugin: ValidDiscoveredPlugin, projectKey: string): boolean {
  return (
    plugin.manifest.requires?.executionLeases === 1 &&
    plugin.manifest.requires?.projects === 1 &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'executionLeases:own') &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'projects:read') &&
    Boolean(plugin.projectScopes?.includes(projectKey))
  )
}

export function dispatchScopedExecutionLease(
  plugin: ValidDiscoveredPlugin,
  method: ExecutionLeaseMethod,
  input: unknown,
  registry: PluginExecutionLeaseRegistry
): unknown {
  switch (method) {
    case 'executionLeases.acquire': {
      const params = executionLeaseAcquireParams.parse(input)
      if (!hasLeaseGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      return executionLeaseAcquireResult.parse(
        registry.acquire(plugin.pluginKey, plugin.generation ?? '', params)
      )
    }
    case 'executionLeases.update': {
      const params = executionLeaseUpdateParams.parse(input)
      if (!hasLeaseGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      return executionLeaseUpdateResult.parse(
        registry.update(plugin.pluginKey, plugin.generation ?? '', params)
      )
    }
    case 'executionLeases.release': {
      const params = executionLeaseReleaseParams.parse(input)
      if (!hasLeaseGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      return executionLeaseReleaseResult.parse(registry.release(plugin.pluginKey, params))
    }
    case 'executionLeases.status': {
      const params = executionLeaseStatusParams.parse(input)
      if (!hasLeaseGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      return executionLeaseStatusResult.parse(registry.status(plugin.pluginKey, params))
    }
  }
}
