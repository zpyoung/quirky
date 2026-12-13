// Waits for a chat's view of the stream to reach a position, as reconciliation does before it
// draws any conclusion from what the replayed stream did not contain.

import type { MercuryCursor } from './mercury-chat-projection'

type Waiter = { cursor: MercuryCursor; done: (reached: boolean) => void }

export class MercuryStreamWaiters {
  private readonly waiters = new Set<Waiter>()

  /** True once `position()` reaches `cursor` in its replay epoch; false on timeout or a break. */
  wait(position: MercuryCursor | null, cursor: MercuryCursor, timeoutMs: number): Promise<boolean> {
    if (atOrPast(position, cursor)) {
      return Promise.resolve(true)
    }
    return new Promise((resolve) => {
      const waiter: Waiter = {
        cursor,
        done: (reached) => {
          clearTimeout(timer)
          this.waiters.delete(waiter)
          resolve(reached)
        }
      }
      const timer = setTimeout(() => waiter.done(false), timeoutMs)
      this.waiters.add(waiter)
    })
  }

  /** The view moved, or stopped trusting the stream. */
  update(position: MercuryCursor | null, broken: boolean): void {
    for (const waiter of Array.from(this.waiters)) {
      if (atOrPast(position, waiter.cursor)) {
        waiter.done(true)
      } else if (broken) {
        waiter.done(false)
      }
    }
  }
}

function atOrPast(position: MercuryCursor | null, cursor: MercuryCursor): boolean {
  return (
    position !== null &&
    position.replayEpoch === cursor.replayEpoch &&
    position.lastSequence >= cursor.lastSequence
  )
}
