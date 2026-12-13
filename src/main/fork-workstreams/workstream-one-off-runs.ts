import type { PipelineDefinition } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { OneOffOutcome, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { WorkstreamLifecycle } from './workstream-lifecycle'
import {
  findActiveOneOff,
  findRecordByOrigin,
  oneOffError,
  type OneOffCreateInput
} from './workstream-one-off-create'
import type { ProvisioningEntry } from './workstream-provisioning-journal'
import type { ResumeCreateOptions } from './workstream-workflow-recovery'
import type { WorkstreamRecordBook } from './workstream-record-book'

type WorkspaceTarget = { hostId: string; workspaceKey: string }

/** One-off pipeline runs on this host: start, end and look up the runs that own a single workspace. */
export class WorkstreamOneOffRuns {
  constructor(
    private readonly book: WorkstreamRecordBook,
    private readonly lifecycle: WorkstreamLifecycle
  ) {}

  create(input: OneOffCreateInput): Promise<Workstream> {
    return this.lifecycle.createOneOff(input)
  }

  /** The run a workflow step made, highest attempt first, archived runs included. */
  findByOrigin(stepKey: string): Workstream | null {
    const found = findRecordByOrigin(
      this.book.all().filter((record) => record.oneOff),
      stepKey
    )
    return found ? structuredClone(found) : null
  }

  /** The identity a workflow step chose before its record exists, when a create was cut short. */
  provisioningFor(stepKey: string): ProvisioningEntry | null {
    return this.book.journal.find(stepKey)
  }

  /** Finishes a half-made run in place, without a second orchestrator. */
  resumeCreate(
    id: string,
    pinnedDefinition?: PipelineDefinition,
    options?: ResumeCreateOptions
  ): Promise<Workstream> {
    return this.lifecycle.resumeCreate(id, pinnedDefinition, options)
  }

  /** Removes a half-made run only when everything it started is proven gone. */
  abandonCreate(id: string): Promise<{ proven: boolean; remaining: string[] }> {
    return this.lifecycle.abandonCreate(id)
  }

  /**
   * Ends a one-off run with its outcome. Idempotent: an archived run comes back as it is. The
   * worktree, its branch and its files are never touched.
   */
  async archive(id: string, outcome: OneOffOutcome): Promise<Workstream> {
    if (!this.book.requireOwned(id).oneOff) {
      throw oneOffError('not_one_off', 'This workstream is not a one-off pipeline run.')
    }
    return this.lifecycle.closeCommit(id, [], { oneOffOutcome: outcome })
  }

  /** Archives a run in the background, for ends nobody is waiting on. */
  scheduleArchive(id: string, outcome: OneOffOutcome): void {
    this.archive(id, outcome).catch((error: unknown) => {
      console.warn('[workstreams] could not archive one-off run', id, error)
    })
  }

  /** Schedules the archive of a finished one-off run; ordinary workstreams are left alone. */
  archiveWhenFinished(id: string): void {
    if (this.book.all().some((record) => record.id === id && record.oneOff)) {
      this.scheduleArchive(id, 'finished')
    }
  }

  /** The active one-off run on a workspace, or null. */
  activeFor(target: WorkspaceTarget): Workstream | null {
    const found = findActiveOneOff(this.book.all(), target)
    return found ? structuredClone(found) : null
  }

  /** The active ordinary workstream that holds a workspace, or null. */
  ordinaryHolderOf(target: WorkspaceTarget): { id: string; name: string } | null {
    const holder = this.book.findOtherHolder(target, '')
    return holder && !holder.oneOff ? { id: holder.id, name: holder.name } : null
  }
}
