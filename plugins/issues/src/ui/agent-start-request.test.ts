import { afterEach, expect, it, vi } from 'vitest'
import { settleAgentStart } from './agent-start-request.js'

afterEach(() => vi.useRealTimers())

it('checks a slow Pando start under the identical operation, without delaying the other issue', async () => {
  vi.useFakeTimers()
  const first = {
    uid: 'WRK4-25',
    operationId: 'disk-space',
    prompt: 'Tell me how much disk space each worktree uses'
  }
  const second = { uid: 'WRK4-26', operationId: 'undo-clean', prompt: 'Undo the last clean' }
  const seen: unknown[] = []
  let waiting = true
  const call = vi.fn(async (_name: string, request: unknown) => {
    seen.push(request)
    if (request === first && waiting) {
      waiting = false
      return { status: 'uncertain', running: true }
    }
    return { status: 'applied' }
  })
  const pending = settleAgentStart(
    call,
    first,
    () => {},
    () => true
  )
  await expect(
    settleAgentStart(
      call,
      second,
      () => {},
      () => true
    )
  ).resolves.toEqual({ status: 'applied' })
  await vi.advanceTimersByTimeAsync(3000)
  await expect(pending).resolves.toEqual({ status: 'applied' })
  expect(seen).toEqual([first, second, first])
  expect(seen[2]).toBe(first)
})

it('keeps a disconnected host uncertain and stops polling when the dialog closes', async () => {
  const call = vi.fn(async () => {
    throw new Error('Host disconnected')
  })
  await expect(
    settleAgentStart(
      call,
      {},
      () => {},
      () => true
    )
  ).resolves.toMatchObject({
    status: 'uncertain',
    reason: 'Host disconnected'
  })
  expect(call).toHaveBeenCalledTimes(1)
  vi.useFakeTimers()
  const running = vi.fn(async () => ({ status: 'uncertain', running: true }))
  const pending = settleAgentStart(
    running,
    {},
    () => {},
    () => false
  )
  await vi.advanceTimersByTimeAsync(3000)
  await expect(pending).resolves.toBeNull()
  expect(running).toHaveBeenCalledTimes(1)
})
