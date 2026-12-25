import { setImmediate as otherWork } from 'node:timers/promises'
import {
  HOST_TRACE_STORE,
  type TraceControlStore,
  type TracePurgeRecord
} from './trace-control-store'
import type { TraceEventStore } from './trace-event-store'

type HistoryPurgeDeps = {
  /** Null while Observe was never turned on here, and once it stopped. */
  control: () => TraceControlStore | null
  /** Null while the event storage can't be opened. */
  events: () => TraceEventStore | null
  now: () => number
}

/** Deletes erased history from this host's own storage. What fails stays pending. */
export class TraceHistoryPurge {
  private running: Promise<void> = Promise.resolve()

  constructor(private readonly deps: HistoryPurgeDeps) {}

  /** Resolves once each deletion that was due is done or has failed. */
  run(): Promise<void> {
    const buried = this.buryPending()
    this.running = this.running.catch(() => {}).then(() => this.deleteBuried(buried))
    return this.running
  }

  /** In one go, so a retry of an erased event is refused from the moment of the erase. */
  private buryPending(): TracePurgeRecord[] {
    const control = this.deps.control()
    const events = control && this.deps.events()
    if (!control) {
      return []
    }
    return control.pendingPurges(HOST_TRACE_STORE).filter((purge) => {
      control.notePurgeAttempt(purge.id, HOST_TRACE_STORE)
      if (!events) {
        control.notePurgeFailure(purge.id, HOST_TRACE_STORE, 'offline')
        return false
      }
      try {
        control.bury(purge.scope, events.tags(purge.collections))
        return true
      } catch (error) {
        noteProblem(control, purge.id, error)
        return false
      }
    })
  }

  /** In steps, because a long history takes seconds and the chats on this host go on meanwhile. */
  private async deleteBuried(purges: readonly TracePurgeRecord[]): Promise<void> {
    for (const { id, collections } of purges) {
      const control = this.deps.control()
      const events = control && this.deps.events()
      const isPending = control?.pendingPurges(HOST_TRACE_STORE).some((due) => due.id === id)
      if (!control || !events || !isPending) {
        continue
      }
      try {
        while (events.eraseSome(collections)) {
          await otherWork()
          if (this.deps.control() !== control) {
            return
          }
        }
        events.purge(collections)
        control.discardDeletedKeys()
        control.acknowledgePurge(id, HOST_TRACE_STORE, this.deps.now())
      } catch (error) {
        noteProblem(control, id, error)
      }
    }
  }
}

function noteProblem(control: TraceControlStore, id: string, error: unknown): void {
  // A message can quote what was being deleted.
  const name = error instanceof Error ? error.name : 'unknown'
  console.warn('[trace-observation] a deletion is still pending:', name)
  control.notePurgeFailure(id, HOST_TRACE_STORE, 'failed')
}
