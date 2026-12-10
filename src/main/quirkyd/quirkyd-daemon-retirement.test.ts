import { describe, expect, it, vi } from 'vitest'

vi.mock('../daemon/daemon-provider-state', () => ({
  requestIdleDaemonRetirement: vi.fn(),
  countLiveDaemonSessionsAndRelays: vi.fn(),
  releaseDaemonRetirementFence: vi.fn()
}))

import { countLiveDaemonSessionsAndRelays } from '../daemon/daemon-provider-state'
import type { DaemonIdleRetirementResult } from '../daemon/daemon-pty-runtime-state'
import { retireQuirkydDaemonIfIdle } from './quirkyd-daemon-retirement'

function ports(
  result: () => Promise<DaemonIdleRetirementResult>,
  liveSessions: number | null = null
) {
  return {
    request: vi.fn(result),
    releaseFence: vi.fn(),
    countLiveSessions: vi.fn(async () => liveSessions),
    timeoutMs: 20
  }
}

describe('best-effort daemon retirement', () => {
  it('reports retired only when the daemon accepted, and keeps its fence', async () => {
    const retiring = ports(async () => ({ state: 'retiring' }))
    expect(await retireQuirkydDaemonIfIdle(retiring)).toMatchObject({ retirement: 'retired' })
    expect(retiring.releaseFence).not.toHaveBeenCalled()
  })

  it('leaves a busy daemon running, reopens admission, and reports live', async () => {
    const busy = ports(async () => ({ state: 'busy', liveSessions: 3 }))
    expect(await retireQuirkydDaemonIfIdle(busy)).toMatchObject({
      retirement: 'live',
      liveSessions: 3
    })
    expect(busy.releaseFence).toHaveBeenCalledOnce()
  })

  it('keeps a relay-owning daemon alive when the retirement reply has no count', async () => {
    vi.mocked(countLiveDaemonSessionsAndRelays).mockResolvedValueOnce(1)
    const outcome = await retireQuirkydDaemonIfIdle({
      request: async () => ({ state: 'busy', liveSessions: null }),
      timeoutMs: 20
    })
    expect(outcome).toMatchObject({ retirement: 'live', liveSessions: 1 })
  })

  it.each([
    [
      'an unsupported daemon',
      async (): Promise<DaemonIdleRetirementResult> => ({ state: 'unsupported' })
    ],
    [
      'an unverifiable census',
      async (): Promise<DaemonIdleRetirementResult> => ({ state: 'unverifiable' })
    ],
    [
      'lost contact',
      async (): Promise<DaemonIdleRetirementResult> => {
        throw new Error('socket closed')
      }
    ],
    ['no answer', () => new Promise<DaemonIdleRetirementResult>(() => {})]
  ])('never reads %s as idle, and reopens admission', async (_name, result) => {
    const unanswered = ports(result)
    expect(await retireQuirkydDaemonIfIdle(unanswered)).toMatchObject({
      retirement: 'unverifiable',
      liveSessions: null
    })
    expect(unanswered.releaseFence).toHaveBeenCalledOnce()
  })

  it('reopens admission again once a timed-out attempt is refused late', async () => {
    let answer: (result: DaemonIdleRetirementResult) => void = () => {}
    const late = ports(() => new Promise((resolve) => (answer = resolve)))
    await retireQuirkydDaemonIfIdle(late)
    expect(late.releaseFence).toHaveBeenCalledOnce()
    answer({ state: 'busy', liveSessions: 1 })
    await vi.waitFor(() => expect(late.releaseFence).toHaveBeenCalledTimes(2))
  })

  it('keeps the fence when a timed-out attempt turns out to retire the daemon', async () => {
    let answer: (result: DaemonIdleRetirementResult) => void = () => {}
    const late = ports(() => new Promise((resolve) => (answer = resolve)))
    const outcome = await retireQuirkydDaemonIfIdle(late)
    answer({ state: 'retiring' })
    // Callers that must not keep a retiring daemon learn the late verdict.
    expect(await outcome.lateRetirement).toBe(true)
    expect(late.releaseFence).toHaveBeenCalledOnce()
  })

  it('reports a late refusal only after admission reopened', async () => {
    let answer: (result: DaemonIdleRetirementResult) => void = () => {}
    const late = ports(() => new Promise((resolve) => (answer = resolve)))
    const outcome = await retireQuirkydDaemonIfIdle(late)
    answer({ state: 'busy', liveSessions: 1 })
    expect(await outcome.lateRetirement).toBe(false)
    expect(late.releaseFence).toHaveBeenCalledTimes(2)
  })
})
