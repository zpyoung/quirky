import { join } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { ActivityKind, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { workstreamError } from './workstream-escalation-port'
import { appendWorkstreamLog } from './workstream-folder'
import { PROVISIONING_DIRECTORY, ProvisioningJournal } from './workstream-provisioning-journal'
import type { WorkstreamStore } from './workstream-store'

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

  constructor(
    private readonly store: WorkstreamStore,
    options: { hostId?: string; now?: () => Date }
  ) {
    this.hostId = options.hostId ?? LOCAL_EXECUTION_HOST_ID
    this.now = options.now ?? (() => new Date())
    this.journal = new ProvisioningJournal(join(store.directory, PROVISIONING_DIRECTORY))
    for (const record of store.loadAll()) {
      this.records.set(record.id, record)
    }
  }

  /** Adds a new record, persisting it first. */
  async insert(record: Workstream): Promise<void> {
    await this.store.save(record)
    this.records.set(record.id, record)
    this.publish(record.id)
  }

  /** Deletes a record from disk and the in-memory map. */
  async remove(id: string): Promise<void> {
    await this.store.delete(id)
    if (this.records.delete(id)) {
      this.publish(id)
    }
  }

  currentPipelineRuns(projectId: string) {
    return this.all().flatMap((record) =>
      record.ownerHostId === this.hostId &&
      record.anchorRepoId === projectId &&
      record.archivedAt === null &&
      record.pipelineRun
        ? [{ workstreamId: record.id, run: record.pipelineRun }]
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
    const draft = structuredClone(this.require(id))
    change(draft)
    if (draft.activity.length > ACTIVITY_CAP) {
      draft.activity = draft.activity.slice(-ACTIVITY_CAP)
    }
    draft.updatedAt = this.now().toISOString()
    await this.store.save(draft)
    this.records.set(id, draft)
    this.publish(id)
    return structuredClone(draft)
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
