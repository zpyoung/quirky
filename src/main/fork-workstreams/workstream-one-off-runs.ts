import type { OneOffOutcome, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { WorkstreamLifecycle } from './workstream-lifecycle'
import {
  draftPrHandoffOf,
  findActiveOneOff,
  oneOffError,
  type DraftPrHandoff,
  type OneOffCreateInput
} from './workstream-one-off-create'
import type { WorkstreamRecordBook } from './workstream-record-book'

export { draftPrHandoffOf, type DraftPrHandoff }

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

  /**
   * Schedules the archive of a finished one-off run; ordinary workstreams are left alone. A run
   * whose pipeline ended on an open draft PR is retained instead (see `scheduleHandoff`).
   */
  archiveWhenFinished(id: string): void {
    const record = this.book.all().find((entry) => entry.id === id && entry.oneOff)
    if (!record) {
      return
    }
    if (draftPrHandoffOf(record)) {
      this.scheduleHandoff(id)
      return
    }
    this.scheduleArchive(id, 'finished')
  }

  /**
   * The draft PR this run is retained to own under its orchestrator, or null when it is not a
   * retained handoff. Retention ends only by an explicit stop (`archive(id, 'stopped')`); nothing
   * here marks the PR ready or merges it.
   */
  draftPrHandoff(id: string): DraftPrHandoff | null {
    const record = this.book.all().find((entry) => entry.id === id)
    return record ? draftPrHandoffOf(record) : null
  }

  /** Records, once, that the orchestrator keeps owning a still-draft PR after its pipeline ended. */
  private scheduleHandoff(id: string): void {
    this.book
      .serialize(id, async () => {
        const handoff = draftPrHandoffOf(this.book.require(id))
        if (!handoff) {
          return
        }
        const subject = handoff.prUrl ?? handoff.stageId
        await this.book.commit(id, (draft) => {
          if (!draft.oneOff || !draftPrHandoffOf(draft)) {
            return
          }
          if (
            draft.activity.some((entry) => entry.kind === 'pr-opened' && entry.subject === subject)
          ) {
            return
          }
          draft.oneOff.prUrl = handoff.prUrl ?? draft.oneOff.prUrl
          this.book.pushActivity(
            draft,
            'pr-opened',
            `Pipeline finished with ${handoff.prUrl ?? 'a draft PR'} still a draft and no checks run on it — this run stays open under its orchestrator until the PR's checks are green or the run is stopped. Quirky does not mark it ready or merge it.`,
            subject
          )
        })
      })
      .catch((error: unknown) => {
        console.warn('[workstreams] could not hand off draft PR for one-off run', id, error)
      })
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
