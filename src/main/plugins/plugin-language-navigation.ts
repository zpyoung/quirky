import { randomUUID } from 'node:crypto'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import {
  LANGUAGE_NAVIGATION_LIMITS,
  languageNavigationCancelParams,
  languageNavigationCancelResult,
  languageNavigationCloseParams,
  languageNavigationCloseResult,
  languageNavigationOpenParams,
  languageNavigationOpenResult,
  languageNavigationQueryParams,
  languageNavigationQueryResult,
  languageNavigationUpdateParams,
  languageNavigationUpdateResult,
  type LanguageNavigationCloseResult,
  type LanguageNavigationOpenRequest,
  type LanguageNavigationOpenResult,
  type LanguageNavigationQuery,
  type LanguageNavigationQueryResult,
  type LanguageNavigationUpdateResult,
  type LanguageOverlay
} from '../../shared/plugins/language-navigation'
import {
  LanguageLease,
  standingLanguageWorkspace,
  type LanguageServersPort
} from '../language-navigation/language-lease'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'
import { ProjectSourceAccess } from './plugin-project-source-access'
import type { SourceSnapshotsPort } from './plugin-source-snapshots'

export type LanguageNavigationMethod =
  | 'languageNavigation.open'
  | 'languageNavigation.query'
  | 'languageNavigation.update'
  | 'languageNavigation.cancel'
  | 'languageNavigation.close'

type LanguageNavigationDeps = {
  /** Finds workspaces for every contract that reads source. */
  sourceSnapshots?: SourceSnapshotsPort
  languageServers?: LanguageServersPort
  projectGrants?: ProjectGrantsSource
}

type OpenLease = {
  held: LanguageLease
  ttlMs: number
  expiresAt: number
  expiry: NodeJS.Timeout
}

type LeaseRecord = {
  lease: string
  operationId: string
  pluginKey: string
  generation: string | undefined
  projectKey: string
  workspaceId: string
  opened?: OpenLease
}

type LiveLease = { record: LeaseRecord; opened: OpenLease }

const LEASE_UNAVAILABLE = { status: 'unavailable', reason: 'lease_unavailable' } as const

/** Leases on this host's language servers, with the caller's access proven again on every call. */
export class PluginLanguageNavigation {
  private readonly records = new Map<string, LeaseRecord>()
  private readonly access: ProjectSourceAccess

  constructor(
    catalog: (() => Promise<ProjectIdentities>) | undefined,
    private readonly deps: LanguageNavigationDeps = {}
  ) {
    this.access = new ProjectSourceAccess(
      'languageNavigation',
      catalog,
      deps.projectGrants,
      (plugin, projectKey) => {
        for (const record of this.owned(plugin).filter((held) => held.projectKey === projectKey)) {
          this.release(record, true)
        }
      }
    )
  }

  async dispatch(
    plugin: ValidDiscoveredPlugin,
    method: LanguageNavigationMethod,
    input: unknown,
    check: () => void
  ) {
    switch (method) {
      case 'languageNavigation.open':
        return languageNavigationOpenResult.parse(
          await this.open(plugin, languageNavigationOpenParams.parse(input), check)
        )
      case 'languageNavigation.query':
        return languageNavigationQueryResult.parse(
          await this.query(plugin, languageNavigationQueryParams.parse(input), check)
        )
      case 'languageNavigation.update': {
        const change = languageNavigationUpdateParams.parse(input)
        return languageNavigationUpdateResult.parse(await this.update(plugin, change, check))
      }
      case 'languageNavigation.cancel': {
        const { projectKey, lease, operationId } = languageNavigationCancelParams.parse(input)
        const cancelled =
          this.find(plugin, projectKey, lease)?.opened?.held.cancel(operationId) ?? false
        return languageNavigationCancelResult.parse({ cancelled })
      }
      case 'languageNavigation.close': {
        const target = languageNavigationCloseParams.parse(input)
        return languageNavigationCloseResult.parse(this.close(plugin, target))
      }
    }
  }

  revokePlugin(pluginKey: string): void {
    for (const record of this.records.values()) {
      if (record.pluginKey === pluginKey) {
        this.release(record, true)
      }
    }
  }

  private release(record: LeaseRecord, now = false): void {
    if (!this.records.delete(record.lease)) {
      return
    }
    const { opened } = record
    record.opened = undefined
    clearTimeout(opened?.expiry)
    opened?.held.release(now)
  }

  private owned(plugin: ValidDiscoveredPlugin): LeaseRecord[] {
    return [...this.records.values()].filter(
      (record) => record.pluginKey === plugin.pluginKey && record.generation === plugin.generation
    )
  }

  private find(plugin: ValidDiscoveredPlugin, projectKey: string, lease: string) {
    return this.owned(plugin).find(
      (record) => record.lease === lease && record.projectKey === projectKey && record.opened
    )
  }

  private async open(
    plugin: ValidDiscoveredPlugin,
    request: LanguageNavigationOpenRequest,
    check: () => void
  ): Promise<LanguageNavigationOpenResult> {
    const { sourceSnapshots: workspaces, languageServers: servers } = this.deps
    const { operationId, projectKey, workspaceId } = request
    if (!workspaces || !servers) {
      throw new Error('unsupported_contract')
    }
    await this.access.authorize(plugin, projectKey, workspaceId, check)
    if (request.hostId !== undefined && request.hostId !== LOCAL_EXECUTION_HOST_ID) {
      return { status: 'unavailable', reason: 'wrong_host' }
    }
    if (request.tree !== 'working') {
      // A server reads the files on disk, which cannot stand in for a commit.
      return { status: 'unavailable', reason: 'historical_unsupported' }
    }
    const refusal = servers.refusal(request.language)
    if (refusal) {
      return { status: 'unavailable', reason: refusal }
    }
    const owned = this.owned(plugin)
    if (owned.some((record) => record.operationId === operationId)) {
      return { status: 'unavailable', reason: 'operation_in_use' }
    }
    if (owned.length >= LANGUAGE_NAVIGATION_LIMITS.leasesPerPlugin) {
      return { status: 'unavailable', reason: 'too_many_leases' }
    }
    const record: LeaseRecord = {
      lease: randomUUID(),
      operationId,
      pluginKey: plugin.pluginKey,
      generation: plugin.generation,
      projectKey,
      workspaceId
    }
    this.records.set(record.lease, record)
    try {
      const workspace = await standingLanguageWorkspace(workspaces, workspaceId)
      await this.access.authorize(plugin, projectKey, workspaceId, check)
      if (!this.records.has(record.lease)) {
        return { status: 'cancelled' }
      }
      if (typeof workspace === 'string') {
        this.release(record)
        return { status: 'unavailable', reason: workspace }
      }
      const target = { workspace, configuration: request.configuration ?? null }
      const ttlMs = request.ttlSeconds * 1000
      record.opened = {
        held: new LanguageLease({ workspaces, servers }, target, request.overlays),
        ttlMs,
        ...this.expiry(record, ttlMs)
      }
      return {
        status: 'open',
        lease: record.lease,
        revision: 1,
        expiresAt: record.opened.expiresAt,
        workspace: {
          hostId: LOCAL_EXECUTION_HOST_ID,
          projectKey,
          workspaceId,
          kind: workspace.kind
        }
      }
    } catch (error) {
      this.release(record)
      throw error
    }
  }

  private expiry(record: LeaseRecord, ttlMs: number): Pick<OpenLease, 'expiresAt' | 'expiry'> {
    const expiry = setTimeout(() => this.release(record), ttlMs)
    expiry.unref()
    return { expiresAt: Date.now() + ttlMs, expiry }
  }

  private renew(record: LeaseRecord, opened: OpenLease): void {
    clearTimeout(opened.expiry)
    Object.assign(opened, this.expiry(record, opened.ttlMs))
  }

  /** The live lease, after proving again that this plugin may read its workspace. */
  private async current(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    lease: string,
    check: () => void
  ): Promise<LiveLease | null> {
    check()
    this.access.requireGrant(plugin, projectKey)
    const record = this.find(plugin, projectKey, lease)
    if (!record) {
      return null
    }
    try {
      await this.access.authorize(plugin, projectKey, record.workspaceId, check)
    } catch (error) {
      if (error instanceof Error && error.message === 'scope_denied') {
        this.release(record, true)
      }
      throw error
    }
    const { opened } = record
    if (!opened) {
      return null
    }
    if (Date.now() >= opened.expiresAt) {
      this.release(record)
      return null
    }
    return { record, opened }
  }

  private async query(
    plugin: ValidDiscoveredPlugin,
    request: LanguageNavigationQuery,
    check: () => void
  ): Promise<LanguageNavigationQueryResult> {
    const { projectKey, lease, operationId, document, kind, limit } = request
    const live = await this.current(plugin, projectKey, lease, check)
    if (!live) {
      return LEASE_UNAVAILABLE
    }
    const { record, opened } = live
    this.renew(record, opened)
    const { relativePath, contentDigest, overlayVersion } = document
    const answer = await opened.held.ask(
      operationId,
      {
        kind,
        document: { relativePath, contentDigest },
        overlayVersion,
        position: 'position' in request ? request.position : null,
        limit
      },
      // The owner may have withdrawn the project, or the lease ended, while the server was thinking.
      { stillAllowed: async () => !!(await this.current(plugin, projectKey, lease, check)) }
    )
    if (answer.status !== 'unavailable') {
      return answer.status === 'ok' ? { ...answer, kind, document } : answer
    }
    const { reason } = answer
    // `languageNavigation@1` has one answer for every document it can't open.
    return {
      status: 'unavailable',
      reason: reason === 'document_beyond_limit' ? 'document_unavailable' : reason
    }
  }

  private async update(
    plugin: ValidDiscoveredPlugin,
    change: { projectKey: string; lease: string; overlays: LanguageOverlay[] },
    check: () => void
  ): Promise<LanguageNavigationUpdateResult> {
    const live = await this.current(plugin, change.projectKey, change.lease, check)
    if (!live) {
      return LEASE_UNAVAILABLE
    }
    const { record, opened } = live
    const revision = opened.held.update(change.overlays)
    this.renew(record, opened)
    return { status: 'updated', revision, expiresAt: opened.expiresAt }
  }

  /** Needs no grant: giving access back must still work after the owner withdrew it. */
  private close(
    plugin: ValidDiscoveredPlugin,
    target: { projectKey: string; lease?: string; operationId?: string }
  ): LanguageNavigationCloseResult {
    const record = this.owned(plugin).find(
      (candidate) =>
        candidate.projectKey === target.projectKey &&
        (target.lease === undefined
          ? candidate.operationId === target.operationId
          : candidate.lease === target.lease && !!candidate.opened)
    )
    if (!record) {
      return { closed: false, usage: null }
    }
    const usage = record.opened ? { ...record.opened.held.usage } : null
    this.release(record)
    return { closed: true, usage }
  }
}
