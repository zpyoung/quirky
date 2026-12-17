import { chatSlotsSettled, subscribeChatSlotsSettled } from './chat-activation-gate'

/** Waits for mounted chats to settle unless the controller withdraws the pending swap. */
export class ChatReleaseSuspension {
  private readonly waiters = new Set<() => void>()

  constructor(private readonly isDisposed: () => boolean) {}

  recheck(): void {
    for (const recheck of this.waiters) {
      recheck()
    }
  }

  waitUntilSettled(stillWanted: () => boolean): Promise<boolean> {
    return new Promise((resolve) => {
      let unsubscribe = (): void => {}
      const recheck = (): void => {
        if (this.isDisposed() || !stillWanted()) {
          finish(false)
        } else if (chatSlotsSettled().settled) {
          finish(true)
        }
      }
      const finish = (result: boolean): void => {
        unsubscribe()
        this.waiters.delete(recheck)
        resolve(result)
      }
      this.waiters.add(recheck)
      unsubscribe = subscribeChatSlotsSettled(recheck)
      recheck()
    })
  }
}
