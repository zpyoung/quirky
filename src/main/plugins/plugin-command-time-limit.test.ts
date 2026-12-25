import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'

const processMocks = vi.hoisted(() => ({ fork: vi.fn() }))
vi.mock('node:child_process', () => ({ fork: processMocks.fork }))

import { startPluginWorker } from './plugin-host-process'

class FakeChild extends EventEmitter {
  connected = true
  stdout = new PassThrough()
  stderr = new PassThrough()
  send = vi.fn()
  kill = vi.fn()
}

afterEach(() => {
  vi.useRealTimers()
})

describe('plugin command time limit', () => {
  async function invoke(method: string, calls: number) {
    vi.useFakeTimers()
    const child = new FakeChild()
    const hostCalls: (() => void)[] = []
    processMocks.fork.mockReturnValue(child)
    const pending = startPluginWorker({
      pluginId: 'quirky-samples.demo',
      rootDir: '/plugin',
      mainEntry: 'worker.js',
      entryPath: '/host.js',
      grantedCapabilities: [],
      log: vi.fn(),
      executeHostCall: () =>
        new Promise((resolve) => hostCalls.push(() => resolve({ ok: true, value: null })))
    })
    child.emit('message', { type: 'ready', commands: ['gate'] })
    const handle = await pending
    const failure = vi.fn()
    const value = vi.fn()
    void handle.invokeCommand('gate').then(value, failure)
    await vi.advanceTimersByTimeAsync(20_000)
    for (let callId = 0; callId < calls; callId++) {
      child.emit('message', { type: 'hostCall', callId, method, params: {}, invocationId: 0 })
    }
    return { child, hostCalls, failure, value }
  }

  it('stands still until every overlapping snapshot call returns, then still stops a hung plugin', async () => {
    const { hostCalls, failure } = await invoke('executionSnapshots.run', 2)

    await vi.advanceTimersByTimeAsync(600_000)
    hostCalls[0]!()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(failure).not.toHaveBeenCalled()

    hostCalls[1]!()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(failure).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('timed out after 30000ms') })
    )
  })

  it('keeps running during any other host call', async () => {
    const { failure } = await invoke('storage.get', 1)

    await vi.advanceTimersByTimeAsync(10_000)

    expect(failure).toHaveBeenCalled()
  })

  it('stays stopped when the command ends before its snapshot call does', async () => {
    const { child, hostCalls, value } = await invoke('executionSnapshots.readState', 1)

    child.emit('message', { type: 'commandResult', callId: 0, ok: true, value: 'done' })
    hostCalls[0]!()
    await vi.advanceTimersByTimeAsync(0)

    expect(value).toHaveBeenCalledWith('done')
    expect(vi.getTimerCount()).toBe(0)
  })
})
