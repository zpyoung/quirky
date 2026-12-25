import type { FrameDelivery } from './frame-delivery.ts'

/** One send at a time. Changes made meanwhile fold into the next one. */
export function latestFrameDelivery(send: () => Promise<void>): FrameDelivery {
  let owed = false
  let sending = false
  let closed = false
  const drain = async () => {
    while (owed && !closed) {
      owed = false
      await send()
    }
    sending = false
  }
  return {
    notify() {
      owed = true
      if (!sending && !closed) {
        sending = true
        queueMicrotask(() => void drain())
      }
    },
    queued: () => (closed ? 0 : Number(sending) + Number(owed)),
    close() {
      closed = true
    }
  }
}
