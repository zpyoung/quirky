import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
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
import type {
  LanguageAnswer,
  LanguageQuestion,
  LanguageTarget,
  LanguageWorkspace
} from '../language-navigation/language-question'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'
import { ProjectSourceAccess } from './plugin-project-source-access'
import { sourceRootIdentity } from './plugin-source-capture'
import type { SourceSnapshotsPort } from './plugin-source-snapshots'

// Under the 30 seconds a plugin command gets, so the caller hears why instead of being cut off.
const QUERY_DEADLINE_MS = 25_000

export type LanguageNavigationMethod =
  | 'languageNavigation.open'
  | 'languageNavigation.query'
  | 'languageNavigation.update'
  | 'languageNavigation.cancel'
  | 'languageNavigation.close'

// Declared here, not beside the servers, so the CLI typecheck graph never reaches the store.
export type LanguageServersPort = {
  refusal: (language: string) => 'unsupported_language' | 'server_missing' | null
  hold: (target: LanguageTarget) => (now?: boolean) => void
  ask: (
    target: LanguageTarget,
    overlays: LanguageOverlay[],
    question: LanguageQuestion,
    signal: AbortSignal
  ) => Promise<LanguageAnswer>
}

type LanguageNavigationDeps = {
  /** Finds workspaces for every contract that reads source. */
  sourceSnapshots?: SourceSnapshotsPort
  languageServers?: LanguageServersPort
  projectGrants?: ProjectGrantsSource
}

type OpenLease = {
  target: LanguageTarget
  overlays: LanguageOverlay[]
  revision: number
  ttlMs: number
  expiresAt: number
  expiry: NodeJS.Timeout
  letGo: (now?: boolean) => void
}

type LeaseRecord = {
  lease: string
  operationId: string
  pluginKey: string
  generation: string | undefined
  projectKey: string
  workspaceId: string
  abort: AbortController
  opened?: OpenLease
  queries: Map<string, AbortController>
  usage: NonNullable<LanguageNavigationCloseResult['usage']>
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
        const running = this.find(plugin, projectKey, lease)?.queries.get(operationId)
        running?.abort('cancelled')
        return languageNavigationCancelResult.parse({ cancelled: !!running })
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
    record.abort.abort()
    clearTimeout(opened?.expiry)
    opened?.letGo(now)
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
      workspaceId,
      abort: new AbortController(),
      queries: new Map(),
      usage: { answers: 0, staleAnswers: 0, cancelledQueries: 0 }
    }
    this.records.set(record.lease, record)
    try {
      const workspace = await this.standingWorkspace(workspaces, workspaceId)
      await this.access.authorize(plugin, projectKey, workspaceId, check)
      if (record.abort.signal.aborted) {
        return { status: 'cancelled' }
      }
      if (typeof workspace === 'string') {
        this.release(record)
        return { status: 'unavailable', reason: workspace }
      }
      const target = { workspace, configuration: request.configuration ?? null }
      const ttlMs = request.ttlSeconds * 1000
      record.opened = {
        target,
        overlays: request.overlays,
        revision: 1,
        ttlMs,
        ...this.expiry(record, ttlMs),
        letGo: servers.hold(target)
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

  private async standingWorkspace(
    workspaces: SourceSnapshotsPort,
    workspaceId: string
  ): Promise<LanguageWorkspace | 'not_found' | 'peer_unsupported'> {
    try {
      const workspace = await workspaces.resolveWorkspace(workspaceId)
      if (!workspace) {
        return 'not_found'
      }
      if (workspace.remote) {
        return 'peer_unsupported'
      }
      const root = await realpath(workspace.path)
      const rootIdentity = await sourceRootIdentity(root)
      return { workspaceId, kind: workspace.kind, root, rootIdentity }
    } catch {
      // Filesystem errors quote absolute paths, so none of their text goes back.
      return 'not_found'
    }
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
    const { sourceSnapshots: workspaces, languageServers: servers } = this.deps
    if (!live || !workspaces || !servers) {
      return LEASE_UNAVAILABLE
    }
    const { record, opened } = live
    const { queries, usage } = record
    if (queries.has(operationId)) {
      return { status: 'unavailable', reason: 'operation_in_use' }
    }
    if (queries.size >= LANGUAGE_NAVIGATION_LIMITS.queriesPerLease) {
      return { status: 'unavailable', reason: 'busy' }
    }
    const { target, overlays, revision } = opened
    const buffer = overlays.find((overlay) => overlay.relativePath === document.relativePath)
    if (buffer?.version !== document.overlayVersion) {
      usage.staleAnswers += 1
      return { status: 'stale' }
    }
    this.renew(record, opened)
    const cancel = new AbortController()
    const deadline = AbortSignal.timeout(QUERY_DEADLINE_MS)
    const signal = AbortSignal.any([record.abort.signal, cancel.signal, deadline])
    queries.set(operationId, cancel)
    let answer: LanguageAnswer
    let stands: boolean
    try {
      const question = {
        kind,
        document: { relativePath: document.relativePath, contentDigest: document.contentDigest },
        position: 'position' in request ? request.position : null,
        limit
      }
      const askable = await this.stillStands(workspaces, target)
      answer = askable ? await servers.ask(target, overlays, question, signal) : { status: 'stale' }
      stands = askable && (await this.stillStands(workspaces, target))
    } finally {
      queries.delete(operationId)
    }
    // The owner may have withdrawn the project, or the lease ended, while the server was thinking.
    const after = await this.current(plugin, projectKey, lease, check)
    if (!after) {
      return LEASE_UNAVAILABLE
    }
    if (cancel.signal.reason === 'cancelled') {
      usage.cancelledQueries += 1
      return { status: 'cancelled' }
    }
    if (!stands || opened.revision !== revision || answer.status === 'stale') {
      usage.staleAnswers += 1
      return { status: 'stale' }
    }
    if (answer.status === 'cancelled') {
      return { status: 'unavailable', reason: 'timed_out' }
    }
    if (answer.status !== 'ok') {
      return answer
    }
    usage.answers += 1
    return { ...answer, kind, revision, document }
  }

  /** Whether the workspace still lives in the folder the lease was opened on. */
  private async stillStands(
    workspaces: SourceSnapshotsPort,
    { workspace }: LanguageTarget
  ): Promise<boolean> {
    const standing = await this.standingWorkspace(workspaces, workspace.workspaceId)
    return (
      typeof standing !== 'string' &&
      standing.kind === workspace.kind &&
      standing.root === workspace.root &&
      standing.rootIdentity === workspace.rootIdentity
    )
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
    opened.overlays = change.overlays
    opened.revision += 1
    for (const query of record.queries.values()) {
      query.abort('stale')
    }
    this.renew(record, opened)
    return { status: 'updated', revision: opened.revision, expiresAt: opened.expiresAt }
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
    const usage = record.opened ? { ...record.usage } : null
    this.release(record)
    return { closed: true, usage }
  }
}
