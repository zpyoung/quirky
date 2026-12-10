import { describe, expect, it } from 'vitest'
import { BrowserPageInputQueue } from './browser-page-input-queue'
import { browserTypingSteps } from './use-mobile-browser-live-typing'

function pendingInput() {
  const { promise: result, resolve: settle } = Promise.withResolvers<boolean>()
  return { result, settle }
}

describe('browser page typing', () => {
  it('replaces a changed grapheme as a whole', () => {
    expect(browserTypingSteps('a👍🏻', 'a👍🏽')).toEqual([{ key: 'Backspace' }, { text: '👍🏽' }])
    expect(browserTypingSteps('abc', 'ab')).toEqual([{ key: 'Backspace' }])
    expect(browserTypingSteps('你好', '你好!')).toEqual([{ text: '!' }])
  })

  it('keeps a focus-moving click behind typing and skips dependent edits after a refusal', async () => {
    const queue = new BrowserPageInputQueue()
    const first = pendingInput()
    const events: string[] = []
    const typing = queue.enqueue(() => first.result)
    const deletion = queue.enqueue(async () => {
      events.push('delete')
      return true
    })
    const click = queue.enqueue(async () => {
      events.push('click')
      return true
    }, true)
    const nextField = queue.enqueue(async () => {
      events.push('new field')
      return true
    })
    first.settle(false)
    await expect(Promise.all([typing, deletion, click, nextField])).resolves.toEqual([
      false,
      false,
      true,
      true
    ])
    expect(events).toEqual(['click', 'new field'])
  })

  it('does not deliver queued typing after the owning page retires', async () => {
    const queue = new BrowserPageInputQueue()
    const first = pendingInput()
    const typing = queue.enqueue(() => first.result)
    let wrote = false
    const next = queue.enqueue(async () => {
      wrote = true
      return true
    })
    queue.retire()
    first.settle(true)
    await expect(Promise.all([typing, next])).resolves.toEqual([true, false])
    expect(wrote).toBe(false)
  })
})
