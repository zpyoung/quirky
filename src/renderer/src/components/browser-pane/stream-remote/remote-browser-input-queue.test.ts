// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { RemoteBrowserInputQueue } from './remote-browser-input-queue'

describe('remote browser input queue', () => {
  it('runs a click after the moves made before it, without waiting for movement to stop', async () => {
    const queue = new RemoteBrowserInputQueue()
    const sent: string[] = []
    const firstMoveStarted = Promise.withResolvers<void>()
    const firstMoveFinished = Promise.withResolvers<void>()
    const hover = queue.latest<string>({
      merge: (_pending, next) => next,
      send: (point) => {
        sent.push(point)
        if (point === 'A') {
          firstMoveStarted.resolve()
          return firstMoveFinished.promise
        }
        return Promise.resolve()
      }
    })
    hover.push('A')
    await firstMoveStarted.promise
    hover.push('B')
    hover.push('C')
    void queue.enqueue(async () => {
      sent.push('click')
    })
    hover.push('D')

    firstMoveFinished.resolve()
    await queue.enqueue(() => Promise.resolve())

    expect(sent).toEqual(['A', 'C', 'click', 'D'])
  })

  it('sends input parked for a frame before an operation queued after it', async () => {
    const queue = new RemoteBrowserInputQueue()
    const sent: string[] = []
    const wheel = queue.latest<number>({
      perFrame: true,
      merge: (pending, next) => (pending ?? 0) + next,
      send: async (delta) => {
        sent.push(`wheel ${delta}`)
      }
    })
    wheel.push(40)
    wheel.push(60)
    await queue.enqueue(async () => {
      sent.push('key')
    })

    expect(sent).toEqual(['wheel 100', 'key'])
  })
})
