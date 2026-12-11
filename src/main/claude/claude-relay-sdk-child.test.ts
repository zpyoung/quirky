import { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { PassThrough, type Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { createClaudeRelaySdkChild } from './claude-relay-sdk-child'

class DirectChild extends ChildProcess {
  override stdin = new PassThrough()
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  override stdio: [PassThrough, PassThrough, PassThrough, undefined, undefined] = [
    this.stdin,
    this.stdout,
    this.stderr,
    undefined,
    undefined
  ]
  override kill = vi.fn(() => true)
}

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    if (!Buffer.isBuffer(chunk)) {
      throw new Error('Expected raw pipe bytes')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

describe('Claude SDK relay child', () => {
  it('waits for the actual relay write before completing queued init, then propagates failure in order', async () => {
    const bridge = createClaudeRelaySdkChild(vi.fn())
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    const secondStarted = Promise.withResolvers<void>()
    const write = vi
      .fn<(text: string) => Promise<void>>()
      .mockReturnValueOnce(first.promise)
      .mockImplementationOnce(() => {
        secondStarted.resolve()
        return second.promise
      })
    const init =
      '{"type":"control_request","request_id":"init","request":{"subtype":"initialize"}}\n'
    const next =
      '{"type":"control_request","request_id":"next","request":{"subtype":"set_model"}}\n'
    const initDone = vi.fn()
    const nextDone = Promise.withResolvers<Error | null | undefined>()
    const fault = Promise.withResolvers<Error>()
    bridge.spawned.on('error', fault.resolve)
    bridge.spawned.stdin.write(init, initDone)
    bridge.spawned.stdin.write(next, nextDone.resolve)

    expect(initDone).not.toHaveBeenCalled()
    bridge.bindRelay(write)
    await Promise.resolve()
    expect(write.mock.calls).toEqual([[init]])
    expect(initDone).not.toHaveBeenCalled()

    first.resolve()
    await secondStarted.promise
    expect(initDone).toHaveBeenCalledOnce()
    expect(initDone.mock.calls[0]?.[0]).toBeFalsy()
    expect(write.mock.calls).toEqual([[init], [next]])

    const lost = new Error('relay write disconnected')
    second.reject(lost)
    expect(await nextDone.promise).toBe(lost)
    expect(await fault.promise).toBe(lost)
    bridge.release()
  })

  it('waits for the app to handle each yielded frame before releasing the contiguous cursor', async () => {
    const taken = vi.fn()
    const bridge = createClaudeRelaySdkChild(taken)
    const first = { type: 'assistant', uuid: 'u1', message: { uuid: 'not-the-frame-id' } }
    const unknown = { type: 'future_type', body: { uuid: 'not-a-top-level-id' } }
    const later = { type: 'result', uuid: 'u2' }
    bridge.data(1, JSON.stringify(first))
    bridge.data(2, '{ "type": "keep_alive" }')
    bridge.data(3, JSON.stringify(unknown))
    bridge.data(4, JSON.stringify(later))
    bridge.data(5, JSON.stringify(later))
    expect(taken).not.toHaveBeenCalled()

    const reader = createInterface({ input: bridge.spawned.stdout })
    const lines = reader[Symbol.asyncIterator]()
    try {
      expect((await lines.next()).value).toBe(JSON.stringify(first))
      expect((await lines.next()).value).toBe('{ "type": "keep_alive" }')
      expect(taken).not.toHaveBeenCalled()
      bridge.handled({ uuid: first.message.uuid })
      expect(taken).not.toHaveBeenCalled()
      bridge.handled(first)
      expect(taken.mock.calls).toEqual([[2]])

      expect((await lines.next()).value).toBe(JSON.stringify(unknown))
      expect((await lines.next()).value).toBe(JSON.stringify(later))
      bridge.handled(later)
      expect(taken.mock.calls).toEqual([[2]])
      bridge.handled(unknown)
      expect(taken.mock.calls).toEqual([[2], [3]])
      bridge.handled(later)
      expect(taken.mock.calls).toEqual([[2], [3], [4]])
      expect((await lines.next()).value).toBe(JSON.stringify(later))
      bridge.handled(later)
      expect(taken.mock.calls).toEqual([[2], [3], [4], [5]])
    } finally {
      reader.close()
      bridge.release()
    }
  })

  it('surfaces a blocked receipt queue overflow as a fault, not as proof of exit', async () => {
    const taken = vi.fn()
    const bridge = createClaudeRelaySdkChild(taken)
    const exit = vi.fn()
    const fault = vi.fn()
    bridge.spawned.on('exit', exit)
    bridge.spawned.on('error', fault)
    const reader = createInterface({ input: bridge.spawned.stdout })
    const lines = reader[Symbol.asyncIterator]()
    try {
      bridge.data(1, '{"type":"system","uuid":"handled"}')
      await lines.next()
      bridge.handled({ uuid: 'handled' })
      bridge.data(2, '{"type":"unknown"}')
      for (let seq = 3; seq <= 5000; seq++) {
        bridge.data(seq, '{"type":"keep_alive"}')
      }
      expect(fault).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ message: expect.stringContaining('reader buffer') })
      )
      expect(taken.mock.calls).toEqual([[1]])
      expect(exit).not.toHaveBeenCalled()
      expect(bridge.spawned.exitCode).toBeNull()

      bridge.exited(null, 'SIGTERM')
      expect(exit).toHaveBeenCalledExactlyOnceWith(null, 'SIGTERM')
      expect(bridge.spawned.signalCode).toBe('SIGTERM')
    } finally {
      reader.close()
      bridge.release()
    }
  })

  it('makes SDK stdin end, kill and release local-only for a relay-owned child', async () => {
    const bridge = createClaudeRelaySdkChild(vi.fn())
    const attempted = vi.fn(async () => {})
    const exit = vi.fn()
    const fault = vi.fn()
    bridge.spawned.on('exit', exit)
    bridge.spawned.on('error', fault)
    bridge.bindRelay(attempted)

    const inputFinished = once(bridge.spawned.stdin, 'finish')
    bridge.spawned.stdin.end()
    await inputFinished
    expect(bridge.spawned.kill('SIGTERM')).toBe(false)
    const outputClosed = Promise.withResolvers<void>()
    bridge.spawned.stdout.once('close', outputClosed.resolve)
    bridge.release()
    await outputClosed.promise
    expect(bridge.spawned.kill('SIGKILL')).toBe(false)
    expect(bridge.spawned.killed).toBe(false)
    expect(attempted).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
    expect(fault).not.toHaveBeenCalled()
  })

  it('pipes direct bytes on both sides of bind and leaves stdout open for bytes after exit', async () => {
    const bridge = createClaudeRelaySdkChild(vi.fn())
    const child = new DirectChild()
    const directError = new Error('direct child reported an error')
    const error = vi.fn()
    const exit = vi.fn()
    bridge.spawned.on('error', error)
    bridge.spawned.on('exit', exit)
    const input = collect(child.stdin)
    const output = collect(bridge.spawned.stdout)

    bridge.spawned.stdin.write(Buffer.from([0, 0x80]))
    child.stdout.write(Buffer.from([0xff, 0]))
    bridge.bindDirect(child)
    bridge.spawned.stdin.end('é', 'latin1')
    expect(await input).toEqual(Buffer.from([0, 0x80, 0xe9]))

    child.emit('error', directError)
    expect(error).toHaveBeenCalledExactlyOnceWith(directError)
    child.emit('exit', 3, null)
    expect(exit).toHaveBeenCalledExactlyOnceWith(3, null)
    expect(bridge.spawned.exitCode).toBe(3)
    child.stdout.end(Buffer.from([0xa0, 0x01]))
    expect(await output).toEqual(Buffer.from([0xff, 0, 0xa0, 0x01]))
    bridge.release()
    expect(child.kill).not.toHaveBeenCalled()
  })
})
