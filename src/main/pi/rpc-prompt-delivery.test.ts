import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { PiRpcPromptDelivery } from './rpc-prompt-delivery'
import type { PiRpcProgressRecovery, PreparedProgressGuidance } from './rpc-progress-recovery'

const deliveries: PiRpcPromptDelivery[] = []
afterEach(() => {
  for (const delivery of deliveries.splice(0)) {
    delivery.end()
  }
  vi.useRealTimers()
})
function rig(guidance?: PiRpcProgressRecovery['prepareGuidance']) {
  const sentFrames: JsonlRpcRecord[] = []
  const committed: PreparedProgressGuidance[] = []
  const released: PreparedProgressGuidance[] = []
  const send = vi.fn(async (frame: JsonlRpcRecord) => {
      sentFrames.push(frame)
    }),
    accepted = vi.fn(),
    settled = vi.fn(),
    beforeWrite = vi.fn()
  const delivery = new PiRpcPromptDelivery({
    send,
    accepted,
    settled,
    beforeWrite,
    commandOnly: vi.fn(),
    rejectedAfterAcceptance: vi.fn(),
    failed: vi.fn(),
    ...(guidance
      ? {
          guidance,
          guidanceCommit: (prepared: PreparedProgressGuidance) => {
            committed.push(prepared)
          },
          guidanceRelease: (prepared: PreparedProgressGuidance) => {
            released.push(prepared)
          }
        }
      : {})
  })
  deliveries.push(delivery)
  return { delivery, send, accepted, settled, beforeWrite, sentFrames, committed, released }
}
const queued = {
  type: 'response',
  command: 'prompt',
  success: true,
  data: { disposition: 'queued' }
}

describe('Pi pending prompt delivery bounds and ownership', () => {
  it('bounds queued prompts even after their acknowledgements arrive', async () => {
    const h = rig()
    for (let i = 0; i < 128; i++) {
      await h.delivery.submit(`prompt:${i}`, i, { type: 'prompt', message: 'queued' })
      h.delivery.reply(queued)
    }
    const before = vi.fn(async () => {})
    expect(
      await h.delivery.submit('overflow', 129, { type: 'prompt', message: 'overflow' }, before)
    ).toMatchObject({ state: 'rejected', rejection: { kind: 'queueFull' } })
    expect(before).not.toHaveBeenCalled()
    expect(h.send).toHaveBeenCalledTimes(128)
    h.delivery.consumeNext()
    await expect(
      h.delivery.submit('after-consumption', 130, { type: 'prompt', message: 'next' })
    ).resolves.toEqual({ state: 'admitted' })
  })

  it('bounds retained retry payload bytes before journal dispatch admission', async () => {
    const h = rig()
    const frame = { type: 'prompt', message: 'x'.repeat(8 * 1024 * 1024 - 128) }
    for (let i = 0; i < 4; i++) {
      await h.delivery.submit(`large:${i}`, i, frame)
    }
    const before = vi.fn(async () => {})
    expect(await h.delivery.submit('overflow', 5, frame, before)).toMatchObject({
      state: 'rejected',
      rejection: { kind: 'queueFull' }
    })
    expect(before).not.toHaveBeenCalled()
    h.delivery.consumeNext()
    await expect(h.delivery.submit('fits-after-consumption', 6, frame)).resolves.toEqual({
      state: 'admitted'
    })
  })

  it('does not consume an input whose dispatch commit has not finished', async () => {
    const h = rig()
    const pending = Promise.withResolvers<void>()
    const submitted = h.delivery.submit(
      'pending',
      1,
      { type: 'prompt', message: 'pending' },
      () => pending.promise
    )
    expect(h.delivery.consumeNext()).toBe(false)
    expect(h.beforeWrite).not.toHaveBeenCalled()
    pending.resolve()
    await submitted
    expect(h.delivery.consumeNext()).toBe(true)
    expect(h.accepted).toHaveBeenCalledWith('pending', 1)
  })

  it('associates a later run with the prompt actually written while an auth retry waits', async () => {
    vi.useFakeTimers()
    const h = rig()
    await h.delivery.submit('retrying', 1, { type: 'prompt', message: 'first' })
    h.delivery.reply({
      type: 'response',
      command: 'prompt',
      success: false,
      error: 'No API key found for provider'
    })
    await h.delivery.submit('second', 2, { type: 'prompt', message: 'second' })
    h.delivery.consumeNext()
    expect(h.accepted).toHaveBeenCalledExactlyOnceWith('second', 2)
    h.delivery.reply(queued)
    await vi.advanceTimersByTimeAsync(250)
    h.delivery.consumeNext()
    expect(h.accepted).toHaveBeenLastCalledWith('retrying', 1)
  })

  it('settles a prompt waiting out a sign-in refusal as never reaching Pi on process teardown', async () => {
    vi.useFakeTimers()
    const h = rig()
    await h.delivery.submit('retrying', 1, { type: 'prompt', message: 'first' })
    h.delivery.reply({
      type: 'response',
      command: 'prompt',
      success: false,
      error: 'No API key found for provider'
    })
    h.delivery.end()
    expect(h.settled).toHaveBeenCalledExactlyOnceWith(
      'retrying',
      expect.objectContaining({
        state: 'rejected',
        rejection: expect.objectContaining({ kind: 'notSignedIn', neverReachedAgent: true })
      })
    )
    expect(vi.getTimerCount()).toBe(0)
  })

  it('settles a re-sent sign-in retry still awaiting its reply as unknown on process teardown', async () => {
    vi.useFakeTimers()
    const h = rig()
    await h.delivery.submit('retrying', 1, { type: 'prompt', message: 'first' })
    h.delivery.reply({
      type: 'response',
      command: 'prompt',
      success: false,
      error: 'No API key found for provider'
    })
    await vi.advanceTimersByTimeAsync(250)
    expect(h.send).toHaveBeenCalledTimes(2)
    h.delivery.end()
    expect(h.settled).toHaveBeenCalledExactlyOnceWith(
      'retrying',
      expect.objectContaining({ state: 'unknown' })
    )
  })
})

it('retains Pi provider detail with sign-in guidance after bounded authentication retries', async () => {
  vi.useFakeTimers()
  const h = rig()
  await h.delivery.submit('signed-out', 1, { type: 'prompt', message: 'hello' })
  for (let attempt = 0; attempt < 9; attempt += 1) {
    h.delivery.reply({
      type: 'response',
      command: 'prompt',
      success: false,
      error: 'No API key found for anthropic'
    })
    await vi.advanceTimersByTimeAsync(250)
  }
  expect(h.settled).toHaveBeenCalledExactlyOnceWith(
    'signed-out',
    expect.objectContaining({
      state: 'rejected',
      rejection: {
        kind: 'notSignedIn',
        detail: { text: 'No API key found for anthropic', audience: 'person' },
        // Pi checks sign-in before it records a prompt, so the agent never had this one.
        neverReachedAgent: true
      }
    })
  )
  expect(h.settled.mock.calls[0]?.[1].reason).toContain('No API key found for anthropic')
  expect(h.settled.mock.calls[0]?.[1].reason).toContain('`pi`')
  expect(h.settled.mock.calls[0]?.[1].reason).toContain('`/login`')
})

describe('Pi pending prompt delivery guidance boundary', () => {
  it('keeps submission order when the first authorization is slow', async () => {
    const guidance = vi.fn(async () => null)
    const h = rig(guidance)
    let open = false
    const slow = h.delivery.submit(
      'first',
      1,
      { type: 'prompt', message: 'first' },
      async () => {
        await vi.waitFor(() => expect(open).toBe(true))
      },
      true
    )
    const second = h.delivery.submit(
      'second',
      2,
      { type: 'prompt', message: 'second' },
      undefined,
      true
    )
    open = true
    await Promise.all([slow, second])
    expect(h.sentFrames.map((frame) => frame.message)).toEqual(['first', 'second'])
  })

  it('never consults guidance for a send refused before dispatch', async () => {
    const guidance = vi.fn(async () => ({ text: 'should not be used', token: 't0' }))
    const h = rig(guidance)
    await expect(
      h.delivery.submit(
        'refused',
        1,
        { type: 'prompt', message: 'hello' },
        async () => {
          throw new Error('refused')
        },
        true
      )
    ).resolves.toMatchObject({ state: 'unknown' })
    expect(guidance).not.toHaveBeenCalled()
    expect(h.sentFrames).toEqual([])
  })

  it('does not write when delivery ends during the guidance lookup', async () => {
    let open = false
    let entered = false
    const guidance = vi.fn(async () => {
      entered = true
      await vi.waitFor(() => expect(open).toBe(true))
      return { text: 'guidance text', token: 't0' }
    })
    const h = rig(guidance)
    const submitted = h.delivery.submit(
      'only',
      1,
      { type: 'prompt', message: 'hello' },
      undefined,
      true
    )
    await vi.waitFor(() => expect(entered).toBe(true))
    h.delivery.end()
    open = true
    await expect(submitted).resolves.toMatchObject({ state: 'unknown' })
    expect(h.sentFrames).toEqual([])
    expect(guidance).toHaveBeenCalledTimes(1)
    expect(h.committed).toEqual([])
    expect(h.released).toEqual([{ text: 'guidance text', token: 't0' }])
  })

  it('passes the remaining byte budget and never writes past the cap guided', async () => {
    const budgets: number[] = []
    const continuations: boolean[] = []
    const guidance = vi.fn(
      async (_frame: JsonlRpcRecord, continuation: boolean, budget: number) => {
        budgets.push(budget)
        continuations.push(continuation)
        return continuation ? { text: 'g'.repeat(4096), token: `t${budgets.length}` } : null
      }
    )
    const h = rig(guidance)
    const big = 'x'.repeat(8 * 1024 * 1024 - 128)
    for (let i = 0; i !== 3; i++) {
      await h.delivery.submit(`big:${i}`, i, { type: 'prompt', message: big }, undefined, false)
    }
    await h.delivery.submit('big:3', 3, { type: 'prompt', message: big }, undefined, true)
    expect(continuations).toEqual([true])
    const frameBytes = Buffer.byteLength(JSON.stringify({ type: 'prompt', message: big }))
    expect(budgets.at(-1)).toBe(32 * 1024 * 1024 - frameBytes * 4)
    expect(h.sentFrames).toHaveLength(4)
    expect(String(h.sentFrames.at(-1)?.message).length).toBe(big.length)
    expect(String(h.sentFrames.at(-1)?.message).startsWith('xxxx')).toBe(true)
    expect(h.committed).toEqual([])
    expect(h.released).toHaveLength(1)
  })

  it('does not run authorization when delivery already ended while queued', async () => {
    const guidance = vi.fn(async () => null)
    const h = rig(guidance)
    const before = vi.fn(async () => {})
    const submitted = h.delivery.submit(
      'queued',
      1,
      { type: 'prompt', message: 'hello' },
      before,
      true
    )
    h.delivery.end()
    await expect(submitted).resolves.toMatchObject({ state: 'unknown' })
    expect(before).not.toHaveBeenCalled()
    expect(guidance).not.toHaveBeenCalled()
    expect(h.sentFrames).toEqual([])
    expect(h.committed).toEqual([])
  })

  it('commits only the prepared guidance it actually attaches', async () => {
    const prepared = { text: 'GUIDE', token: 't1' }
    const guidance = vi.fn(async () => prepared)
    const h = rig(guidance)
    await h.delivery.submit('one', 1, { type: 'prompt', message: 'hello' }, undefined, true)
    expect(h.sentFrames[0]?.message).toBe('GUIDE\n\nhello')
    expect(h.committed).toEqual([prepared])
    expect(h.released).toEqual([])
  })

  it('commits the first concurrent guidance and releases the arrival that no longer fits', async () => {
    let preparedCount = 0
    const guidance = vi.fn(async (_frame: JsonlRpcRecord, continuation: boolean) => {
      if (!continuation) {
        return null
      }
      preparedCount += 1
      return { text: 'g'.repeat(3 * 1024 * 1024), token: `t${preparedCount}` }
    })
    const h = rig(guidance)
    const frameText = 'x'.repeat(4 * 1024 * 1024 - 128)
    for (let i = 0; i !== 5; i++) {
      await h.delivery.submit(
        `fill:${i}`,
        i,
        { type: 'prompt', message: frameText },
        undefined,
        false
      )
    }
    const sixth = h.delivery.submit(
      'sixth',
      5,
      { type: 'prompt', message: frameText },
      undefined,
      true
    )
    const seventh = h.delivery.submit(
      'seventh',
      6,
      { type: 'prompt', message: frameText },
      undefined,
      true
    )
    await Promise.all([sixth, seventh])
    expect(h.sentFrames).toHaveLength(7)
    expect(String(h.sentFrames[5]?.message).startsWith('gggg')).toBe(true)
    expect(String(h.sentFrames[6]?.message).length).toBe(frameText.length)
    expect(String(h.sentFrames[6]?.message).startsWith('xxxx')).toBe(true)
    expect(h.committed).toHaveLength(1)
    expect(h.released).toHaveLength(1)
  })
})
