import { join } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { ActivityKind, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { workstreamError } from './workstream-escalation-port'
import { appendWorkstreamLog } from './workstream-folder'
import { PROVISIONING_DIRECTORY, ProvisioningJournal } from './workstream-provisioning-journal'
import type { WorkstreamStore } from './workstream-store'
import type { WorkstreamPorts } from './workstream-service-ports'

import { PipelineHistoryStore, type ReadPipelineUsage } from './pipeline-history-store'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { queueHistory, historyDigest, historyProject } from './pipeline-history-delta'
const ACTIVITY_CAP = 500

export function holdsWorkspace(
  workstream: Workstream,
  target: { hostId: string; workspaceKey: string }
): boolean {
  return (
    (workstream.home.hostId === target.hostId &&
      workstream.home.workspaceKey === target.workspaceKey) ||
    workstream.members.some(
      (member) => member.hostId === target.hostId && member.workspaceKey === target.workspaceKey
    )
  )
}

/**
 * The in-memory copy of every record plus the rules for changing one: lookups that refuse by the
 * common errors, a per-key queue so read-modify-write cycles never interleave, and a commit that
 * persists before it publishes.
 */
export class WorkstreamRecordBook {
  readonly hostId: string
  readonly now: () => Date
  /** The identities workflow-origin creates chose before their first effect. */
  readonly journal: ProvisioningJournal
  private readonly records = new Map<string, Workstream>()
  private readonly tails = new Map<string, Promise<unknown>>()
  private readonly listeners = new Set<(id: string) => void>()

  private readonly history: PipelineHistoryStore
  private readonly readUsage?: ReadPipelineUsage
  private readonly usageVersions = new Map<string, number>()
  private readonly capturing = new Set<string>()
  private readonly dirty = new Set<string>()
  constructor(
    private readonly store: WorkstreamStore,
    options: { readPipelineUsage?: ReadPipelineUsage; hostId?: string; now?: () => Date }
  ) {
    this.hostId = options.hostId ?? LOCAL_EXECUTION_HOST_ID
    this.history = new PipelineHistoryStore(store.directory, this.hostId)
    this.readUsage = options.readPipelineUsage
    this.now = options.now ?? (() => new Date())
    this.journal = new ProvisioningJournal(join(store.directory, PROVISIONING_DIRECTORY))
    for (const record of store.loadAll()) {
      this.records.set(record.id, record)
      if (
        record.ownerHostId === this.hostId &&
        historyProject(record) &&
        (record.pipelineHistory || record.pipelineRun)
      ) {
        void this.serialize(record.id, async () => {
          const draft = structuredClone(record)
          if (!draft.pipelineHistory || draft.pipelineHistory.overflow) {
            queueHistory(record, draft, true)
            await this.store.save(draft)
            this.records.set(draft.id, draft)
          }
          await this.acknowledge(draft)
          this.captureUsage(draft)
          this.publish(draft.id)
        }).catch(() => console.warn('[workstreams] Could not recover pipeline history', record.id))
      }
    }
  }

  /** Adds a new record, persisting it first. */
  async insert(record: Workstream): Promise<void> {
    const draft = structuredClone(record)
    if (draft.ownerHostId === this.hostId) {
      queueHistory(undefined, draft)
    }
    await this.persist(draft)
    this.publish(record.id)
  }

  /** Deletes a record from disk and the in-memory map. */
  async remove(id: string): Promise<void> {
    const record = this.records.get(id)
    if (record) {
      this.requireHistoryDrain(record)
    }
    await this.store.delete(id)
    if (this.records.delete(id)) {
      this.publish(id)
    }
  }

  requireHistoryDrain(record: Workstream) {
    if (!this.history.drain(record)) {
      throw new Error('Pipeline history is unavailable. Retry after storage recovers.')
    }
  }

  async resolveHistorySession(
    ports: Pick<WorkstreamPorts, 'sessionWorkspace'>,
    project: string,
    runId: string,
    sessionId: string
  ) {
    const run = this.pipelineHistory(project).runs.find((row) => row.runId === runId)
    const session = run?.stages
      .flatMap((stage) => stage.sessions)
      .find((s) => s.sessionId === sessionId)
    if (!run || !session) {
      return null
    }
    const location = await ports.sessionWorkspace(sessionId)
    const stream = this.requireOwned(run.workstreamId)
    if (!location || location.hostId !== this.hostId || historyProject(stream) !== project) {
      return null
    }
    const { workspaceKey, hostId } = location
    const member = session.memberId === historyDigest([hostId, workspaceKey])
    const home = stream.home.hostId === hostId && stream.home.workspaceKey === workspaceKey
    if (
      !home &&
      !member &&
      !(stream.oneOff?.hostId === hostId && stream.oneOff.workspaceKey === workspaceKey)
    ) {
      return null
    }
    const target = { agent: session.agent, sessionId }
    if (workspaceKey.startsWith('folder:')) {
      return home || workspaceKey === project
        ? { ...target, folderId: workspaceKey.slice('folder:'.length) }
        : null
    }
    const worktreeId = workspaceKey.slice('worktree:'.length)
    return workspaceKey.startsWith('worktree:') && getRepoIdFromWorktreeId(worktreeId) === project
      ? { ...target, worktreeId }
      : null
  }

  pipelineHistory(project: string) {
    const page = this.history.read(project)
    page.degraded ||= this.all().some(
      (r) =>
        r.ownerHostId === this.hostId &&
        historyProject(r) === project &&
        (!!r.pipelineHistory?.pending.length || r.pipelineHistory?.overflow === true)
    )
    return page
  }

  private captureUsage(record: Workstream) {
    const read = this.readUsage
    const project = historyProject(record)
    const { id } = record
    if (!read || !project || !record.pipelineHistory) {
      return
    }
    if (this.capturing.has(id)) {
      this.dirty.add(id)
      return
    }
    this.capturing.add(id)
    void this.history
      .capture(project, id, read)
      .then((changed) => {
        if (changed) {
          this.usageVersions.set(id, (this.usageVersions.get(id) ?? 0) + 1)
          this.publish(id)
        }
      })
      .catch(() => console.warn('[workstreams] Usage unavailable', id))
      .finally(() => {
        this.capturing.delete(id)
        if (this.dirty.delete(id)) {
          this.captureUsage(record)
        }
      })
  }

  private async acknowledge(record: Workstream) {
    if (!record.pipelineHistory?.pending.length || !this.history.drain(record)) {
      return
    }
    const ack = { ...record, pipelineHistory: { ...record.pipelineHistory, pending: [] } }
    try {
      await this.store.save(ack)
      this.records.set(record.id, ack)
    } catch {
      console.warn('[workstreams] Pipeline history acknowledgment deferred', record.id)
    }
  }

  private async persist(record: Workstream) {
    await this.store.save(record)
    this.records.set(record.id, record)
    if (record.pipelineHistory?.pending.length) {
      await this.acknowledge(record)
      this.captureUsage(record)
    }
  }

  currentPipelineRuns(projectId: string) {
    return this.all().flatMap((record) =>
      record.ownerHostId === this.hostId &&
      historyProject(record) === projectId &&
      record.archivedAt === null &&
      record.pipelineRun
        ? [
            {
              workstreamId: record.id,
              run: record.pipelineRun,
              sequence:
                (record.pipelineHistory?.sequence ?? 0) + (this.usageVersions.get(record.id) ?? 0)
            }
          ]
        : []
    )
  }

  all(): Workstream[] {
    return [...this.records.values()]
  }

  onChanged(listener: (id: string) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Runs `work` after everything already queued under `key`. */
  serialize<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve()
    const result = previous.then(work, work)
    const tail = result.catch(() => undefined)
    this.tails.set(key, tail)
    void tail.then(() => {
      if (this.tails.get(key) === tail) {
        this.tails.delete(key)
      }
    })
    return result
  }

  /**
   * Runs `work` while no other workstream can claim the same workspace. Exclusivity is checked
   * against committed records, so the check and the commit must sit in one claim.
   */
  claimWorkspace<T>(
    target: { hostId: string; workspaceKey: string },
    work: () => Promise<T>
  ): Promise<T> {
    return this.serialize(`claim:${target.hostId}:${target.workspaceKey}`, work)
  }

  require(id: string): Workstream {
    const record = this.records.get(id)
    if (!record) {
      throw workstreamError('workstream_not_found', `No workstream ${id}.`)
    }
    return record
  }

  requireOwned(id: string): Workstream {
    const record = this.require(id)
    if (record.ownerHostId !== this.hostId) {
      throw workstreamError('not_owner', 'This workstream is owned by another host.', {
        ownerHostId: record.ownerHostId
      })
    }
    return record
  }

  requireActive(id: string): Workstream {
    const record = this.requireOwned(id)
    if (record.archivedAt !== null) {
      throw workstreamError('workstream_archived', 'This workstream is archived.')
    }
    return record
  }

  findByRun(runId: string): Workstream | undefined {
    return this.all().find((record) => record.archivedAt === null && record.runId === runId)
  }

  findByOrchestratorSession(agentSessionId: string): Workstream | undefined {
    return this.all().find(
      (record) =>
        record.archivedAt === null && record.orchestrator.agentSessionId === agentSessionId
    )
  }

  findByAgentSession(agentSessionId: string): Workstream | undefined {
    return (
      this.findByOrchestratorSession(agentSessionId) ??
      this.all().find(
        (record) => record.archivedAt === null && record.liaison?.agentSessionId === agentSessionId
      )
    )
  }

  findOtherHolder(
    target: { hostId: string; workspaceKey: string },
    exceptId: string
  ): Workstream | undefined {
    return this.all().find(
      (record) =>
        record.id !== exceptId && record.archivedAt === null && holdsWorkspace(record, target)
    )
  }

  assertNotInOtherWorkstream(
    target: { hostId: string; workspaceKey: string },
    exceptId: string
  ): void {
    const other = this.findOtherHolder(target, exceptId)
    if (other) {
      throw workstreamError(
        'workspace_in_other_workstream',
        `${target.workspaceKey} already belongs to workstream ${other.name}.`,
        { workstreamId: other.id }
      )
    }
  }

  pushActivity(
    draft: Workstream,
    kind: ActivityKind,
    summary: string,
    subject: string | null
  ): void {
    draft.activity.push({ at: this.now().toISOString(), kind, summary, subject })
  }

  /** Serialized read-modify-write on an active, owned record. */
  mutate(
    id: string,
    change: (draft: Workstream) => void,
    afterCommit?: () => void
  ): Promise<Workstream> {
    return this.serialize(id, async () => {
      this.requireActive(id)
      const updated = await this.commit(id, change)
      afterCommit?.()
      return updated
    })
  }

  /** Applies `change` to a copy, persists it, then swaps it in; a throw leaves the record as it was. */
  async commit(id: string, change: (draft: Workstream) => void): Promise<Workstream> {
    const original = this.require(id)
    if (original.pipelineHistory?.pending.length) {
      await this.acknowledge(original)
    }
    const previous = this.require(id)
    const draft = structuredClone(previous)
    change(draft)
    if (draft.activity.length > ACTIVITY_CAP) {
      draft.activity = draft.activity.slice(-ACTIVITY_CAP)
    }
    draft.updatedAt = this.now().toISOString()
    if (previous.ownerHostId === this.hostId) {
      if (
        previous.pipelineRun &&
        (previous.pipelineRun.id !== draft.pipelineRun?.id ||
          (!previous.archivedAt && draft.archivedAt))
      ) {
        this.requireHistoryDrain(previous)
      }
      queueHistory(previous, draft)
    }
    await this.persist(draft)
    this.publish(id)
    return structuredClone(this.require(id))
  }

  private publish(id: string): void {
    for (const listener of this.listeners) {
      try {
        listener(id)
      } catch (error) {
        console.warn('[workstreams] change listener failed', error)
      }
    }
  }

  /** Appends to log.md; a failed write is reported and never fails the change it describes. */
  async logLine(record: Workstream, text: string): Promise<void> {
    try {
      await appendWorkstreamLog(record.home.folderPath, text, this.now().toISOString())
    } catch (error) {
      console.warn('[workstreams] could not append to log.md', record.id, error)
    }
  }
}
