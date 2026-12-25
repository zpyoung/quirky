import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { Watch } from '@earendil-works/chord/watch'
import type { FrameDelivery } from './frame-delivery.ts'

/** Chord's watch lifecycle. A root replacement makes it keep the newest revision only. */
export function chordWatchDelivery(send: () => Promise<void>): FrameDelivery {
  let revision = 0
  let taken = 0
  let sending = false
  const watch = new Watch<number>(
    revision,
    () => {},
    (error) => {
      throw error
    }
  )
  watch.start(async (call) => {
    if (call.kind === 'value') {
      // Watch hides its queue, so the owed call is counted here.
      taken = call.value
      sending = true
      await send()
      sending = false
    }
  })
  return {
    notify() {
      revision += 1
      watch.advance(
        { kind: 'value', value: revision, ops: [['r', revision]], retired: false },
        BACKGROUND_CONTEXT
      )
    },
    queued: () => Number(sending) + Number(revision > taken),
    close() {
      taken = revision
      sending = false
      void watch.stop()
    }
  }
}
