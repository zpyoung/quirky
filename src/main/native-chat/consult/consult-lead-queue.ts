// Owner work that waits for the lead: an `@@` message queues behind the lead's active turn, as any
// owner message does, and runs once the lead is idle, in the order it arrived.

import { runKeyedSerializedOperation } from '../../cli/keyed-promise-queue'
import type { PeerTurnHost } from './peer-turn-runner'

const LEAD_IDLE_POLL_MS = 1_000

export class ConsultLeadQueue {
  private readonly queues = new Map<string, Promise<void>>()

  constructor(
    private readonly isWorking: (sessionId: string) => Promise<boolean>,
    private readonly turns: Pick<PeerTurnHost, 'subscribeTurnCompletions'>
  ) {}

  whenIdle(leadSessionId: string, task: () => Promise<void>): Promise<void> {
    return runKeyedSerializedOperation(this.queues, leadSessionId, async () => {
      while (await this.isWorking(leadSessionId)) {
        await this.nextEdge(leadSessionId)
      }
      await task()
    })
  }

  /** A turn of the lead settling, or a poll's worth of time: working may end with no turn edge. */
  private nextEdge(leadSessionId: string): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, LEAD_IDLE_POLL_MS)
      const stop = this.turns.subscribeTurnCompletions({
        id: `consult:lead-idle:${leadSessionId}`,
        emit: (event) => {
          if (event.type === 'completion' && event.completion.sessionId === leadSessionId) {
            done()
          }
        }
      })
      function done(): void {
        clearTimeout(timer)
        stop()
        resolve()
      }
    })
  }
}
