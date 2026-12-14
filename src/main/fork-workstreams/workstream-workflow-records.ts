import type { PipelineDefinition } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Todo, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { WorkstreamLifecycle } from './workstream-lifecycle'
import { findRecordByOrigin } from './workstream-one-off-create'
import type { ProvisioningEntry } from './workstream-provisioning-journal'
import type { WorkstreamRecordBook } from './workstream-record-book'
import type { ResumeCreateOptions } from './workstream-workflow-recovery'

/**
 * What workflow launchers need from workstream records: find what a step made by its step key,
 * finish or give up on a half-made record, and read the base a workflow approved for workers.
 */
export class WorkstreamWorkflowRecords {
  constructor(
    private readonly book: WorkstreamRecordBook,
    private readonly lifecycle: WorkstreamLifecycle
  ) {}

  /** The ordinary workstream a workflow step made, highest attempt, archived ones included. */
  findByOrigin(stepKey: string): Workstream | null {
    const found = findRecordByOrigin(
      this.book.all().filter((record) => !record.oneOff),
      stepKey
    )
    return found ? structuredClone(found) : null
  }

  /** The todo a workflow step added, with the workstream that holds it. */
  findTodoByOrigin(stepKey: string): { workstream: Workstream; todo: Todo } | null {
    for (const record of this.book.all()) {
      const todo = record.todos.find((entry) => entry.origin?.stepKey === stepKey)
      if (todo) {
        return { workstream: structuredClone(record), todo: structuredClone(todo) }
      }
    }
    return null
  }

  /** The identity a step chose before its record exists, when a create was cut short. */
  provisioningFor(stepKey: string): ProvisioningEntry | null {
    return this.book.journal.find(stepKey)
  }

  /** Finishes a half-made record in place, without a second orchestrator. */
  resumeCreate(
    id: string,
    pinnedDefinition?: PipelineDefinition,
    options?: ResumeCreateOptions
  ): Promise<Workstream> {
    return this.lifecycle.resumeCreate(id, pinnedDefinition, options)
  }

  /** Removes a half-made record only when everything it started is proven gone. */
  abandonCreate(id: string): Promise<{ proven: boolean; remaining: string[] }> {
    return this.lifecycle.abandonCreate(id)
  }

  /** The base a workflow approved for workers in this repo, or null when there is none. */
  workerBaseFor(id: string, repoId: string): string | null {
    const base = this.book.all().find((record) => record.id === id)?.workerBase
    return base?.repoId === repoId ? base.baseRef : null
  }
}
