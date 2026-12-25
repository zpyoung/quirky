import { randomUUID } from 'node:crypto'
import { digestOf } from '../content-digest'
import type { GenerationRecord } from '../store/index-generation'
import { MissingShard, QuotaExceeded, type IndexStore } from '../store/index-store'
import type { IndexContext } from './index-context'
import {
  generationId,
  IndexRefresh,
  type RefreshOutcome,
  type RefreshProgress,
  type RefreshStats
} from './index-refresh'
import { partitionKey, type IndexRequest } from './index-request'
import { readProjectConfiguration } from './project-configuration'
import {
  RefreshCancelled,
  RefreshStopped,
  WorkspaceSource,
  type StopReason
} from './workspace-source'

type Session = {
  operationId: string
  projectKey: string
  requestDigest: string
  refresh: IndexRefresh
  steps: AsyncGenerator<RefreshProgress, RefreshOutcome>
  running: boolean
  usedAt: number
}

export type RefreshResult =
  | { status: 'ready'; generation: GenerationRecord; unchanged: boolean; stats: RefreshStats }
  | ({ status: 'building'; operationId: string } & RefreshProgress)
  | { status: 'cancelled' }
  | {
      status: 'unavailable'
      reason:
        | StopReason
        | 'quota_exceeded'
        | 'superseded'
        | 'cache_changed'
        | 'refresh_in_progress'
        | 'operation_reused'
    }

export type IndexStatus =
  | { status: 'current' | 'outdated'; generation: GenerationRecord }
  | { status: 'absent' }
  | { status: 'cancelled' }
  | { status: 'unavailable'; reason: StopReason }

/** The host ends a command after 30 seconds, and one step can still be under way at the deadline. */
const SLICE_MS = 15_000
/** The host gives this plugin 8 snapshots, and other commands need some of them. */
const MAX_SESSIONS = 4
const IDLE_MS = 15 * 60 * 1000

/** Drives refreshes across commands: one at a time for each line of generations. */
export class RefreshSessions {
  private readonly sessions = new Map<string, Session>()

  constructor(
    private readonly store: IndexStore,
    private readonly sliceMs = SLICE_MS
  ) {}

  /** Starts a refresh, or goes on with the one this operation started. */
  async advance(
    context: IndexContext,
    request: IndexRequest,
    operationId: string
  ): Promise<RefreshResult> {
    const key = digestOf(partitionKey(request))
    const requestDigest = digestOf(request)
    const known = this.sessions.get(key)
    if (known?.running) {
      return { status: 'unavailable', reason: 'refresh_in_progress' }
    }
    if (known?.operationId === operationId) {
      return known.requestDigest === requestDigest
        ? this.slice(context, key, known)
        : { status: 'unavailable', reason: 'operation_reused' }
    }
    // In place before anything is awaited, so a second command can't start one next to it.
    const session = this.start(context, request, operationId, requestDigest)
    this.sessions.set(key, session)
    if (known) {
      // Its files are parsed and kept, so whoever started it loses little by starting again.
      await this.end(context, key, known)
    }
    await this.limitSessions(context, session)
    return this.slice(context, key, session)
  }

  /** Compares the published index with the workspace as it is now. It never builds anything. */
  async status(context: IndexContext, request: IndexRequest): Promise<IndexStatus> {
    const published = this.store.published(partitionKey(request))
    if (!published) {
      return { status: 'absent' }
    }
    const operationId = randomUUID()
    try {
      const source = await WorkspaceSource.open(context, request, operationId)
      try {
        // For a whole workspace, the manifest digest already covers every settings file.
        const entries = request.within ? await source.entries(context) : []
        const configuration = await readProjectConfiguration(
          () => context,
          source,
          entries,
          request,
          operationId
        )
        const { record } = published
        const now = generationId(source, request, configuration)
        return { status: record.id === now ? 'current' : 'outdated', generation: record }
      } finally {
        await source.close(context)
      }
    } catch (error) {
      if (error instanceof RefreshStopped) {
        return { status: 'unavailable', reason: error.reason }
      }
      if (error instanceof RefreshCancelled) {
        return { status: 'cancelled' }
      }
      throw error
    }
  }

  async cancel(
    context: IndexContext,
    projectKey: string,
    operationId: string
  ): Promise<{ cancelled: boolean }> {
    for (const [key, session] of this.sessions) {
      if (session.projectKey === projectKey && session.operationId === operationId) {
        await this.end(context, key, session)
        return { cancelled: true }
      }
    }
    return { cancelled: false }
  }

  /** Gives back the snapshots of refreshes nobody continued. */
  async endIdle(context: IndexContext): Promise<void> {
    const before = Date.now() - IDLE_MS
    for (const [key, session] of this.sessions) {
      if (!session.running && session.usedAt < before) {
        await this.end(context, key, session)
      }
    }
  }

  private start(
    context: IndexContext,
    request: IndexRequest,
    operationId: string,
    requestDigest: string
  ): Session {
    // The caller's ID can come back after a refresh ended, while the host needs a fresh one.
    const refresh = new IndexRefresh(this.store, request, randomUUID(), context)
    return {
      operationId,
      projectKey: request.projectKey,
      requestDigest,
      refresh,
      steps: refresh.run(),
      running: true,
      usedAt: Date.now()
    }
  }

  private async limitSessions(context: IndexContext, newest: Session): Promise<void> {
    // The host only lets a caller close snapshots of its own project.
    const own = [...this.sessions].filter(([, one]) => one.projectKey === newest.projectKey)
    const idle = own
      .filter(([, session]) => session !== newest && !session.running)
      .sort(([, a], [, b]) => a.usedAt - b.usedAt)
    for (const [key, session] of idle.slice(0, Math.max(0, own.length - MAX_SESSIONS))) {
      await this.end(context, key, session)
    }
  }

  private async slice(
    context: IndexContext,
    key: string,
    session: Session
  ): Promise<RefreshResult> {
    const deadline = Date.now() + this.sliceMs
    session.running = true
    session.refresh.context = context
    let finished = true
    try {
      for (;;) {
        const step = await session.steps.next()
        if (step.done) {
          return step.value.status === 'superseded'
            ? { status: 'unavailable', reason: 'superseded' }
            : step.value
        }
        if (Date.now() >= deadline) {
          finished = false
          return { status: 'building', operationId: session.operationId, ...step.value }
        }
      }
    } catch (error) {
      return stopped(error)
    } finally {
      session.running = false
      session.usedAt = Date.now()
      if (finished) {
        this.forget(key, session)
      }
    }
  }

  private async end(context: IndexContext, key: string, session: Session): Promise<void> {
    this.forget(key, session)
    await session.refresh.cancel(context)
    if (!session.running) {
      session.refresh.context = context
      await session.steps.return({ status: 'superseded' })
    }
  }

  private forget(key: string, session: Session): void {
    if (this.sessions.get(key) === session) {
      this.sessions.delete(key)
    }
  }
}

function stopped(error: unknown): RefreshResult {
  if (error instanceof RefreshCancelled) {
    return { status: 'cancelled' }
  }
  if (error instanceof RefreshStopped) {
    return { status: 'unavailable', reason: error.reason }
  }
  if (error instanceof QuotaExceeded) {
    return { status: 'unavailable', reason: 'quota_exceeded' }
  }
  if (error instanceof MissingShard) {
    return { status: 'unavailable', reason: 'cache_changed' }
  }
  throw error
}
