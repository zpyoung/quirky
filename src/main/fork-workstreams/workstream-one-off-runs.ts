import type { OneOffOutcome, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { WorkstreamLifecycle } from './workstream-lifecycle'
import { findActiveOneOff, oneOffError, type OneOffCreateInput } from './workstream-one-off-create'
import type { WorkstreamRecordBook } from './workstream-record-book'

type WorkspaceTarget = { hostId: string; workspaceKey: string }

/** One-off pipeline runs on this host: start, end and look up the runs that own a single workspace. */
export class WorkstreamOneOffRuns {
  constructor(
    private readonly book: WorkstreamRecordBook,
    private readonly lifecycle: WorkstreamLifecycle,
    private readonly onArchived?: (workstream: Workstream) => void
  ) {}

  create(input: OneOffCreateInput): Promise<Workstream> {
    return this.lifecycle.createOneOff(input)
  }

  /**
   * Ends a one-off run with its outcome. Idempotent: an archived run comes back as it is. The
   * worktree, its branch and its files are never touched.
   */
  async archive(id: string, outcome: OneOffOutcome): Promise<Workstream> {
    if (!this.book.requireOwned(id).oneOff) {
      throw oneOffError('not_one_off', 'This workstream is not a one-off pipeline run.')
    }
    const workstream = await this.lifecycle.closeCommit(id, [], { oneOffOutcome: outcome })
    if (outcome !== 'stopped' && workstream.oneOff?.outcome === outcome) {
      this.onArchived?.(workstream)
    }
    return workstream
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
