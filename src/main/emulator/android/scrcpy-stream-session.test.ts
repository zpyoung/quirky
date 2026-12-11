import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScrcpyStreamSession } from './scrcpy-stream-session'

const io = vi.hoisted(() => ({ spawn: vi.fn(), connect: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: io.spawn }))
vi.mock('node:net', () => ({ connect: io.connect }))
vi.mock('../emulator-probe', () => ({ emulatorProbe: vi.fn(), emulatorProbeError: vi.fn() }))

class TestSocket extends EventEmitter {
  writable = true
  destroyed = false
  destroy = vi.fn(() => {
    this.destroyed = true
  })
  write = vi.fn((_: Buffer, callback: (error?: Error) => void) => callback())
  setTimeout = vi.fn()
  resume = vi.fn()
}

function packet(size: number, meta = 123n): Buffer {
  const result = Buffer.alloc(12 + size, 7)
  result.writeBigUInt64BE(meta, 0)
  result.writeUInt32BE(size, 8)
  return result
}

function handshake(): Buffer {
  const result = Buffer.alloc(77)
  result.write('test-device', 1)
  result.write('h264', 65)
  result.writeUInt32BE(1080, 69)
  result.writeUInt32BE(2400, 73)
  return result
}

async function startSession({ hasHardwareKeyboard = false } = {}) {
  const video = new TestSocket()
  const control = new TestSocket()
  const server = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn()
  })
  io.spawn.mockReturnValue(server)
  io.connect.mockReturnValueOnce(video).mockReturnValueOnce(control)
  const callbacks = { onMeta: vi.fn(), onFrame: vi.fn(), onError: vi.fn(), onClose: vi.fn() }
  const runner = vi.fn(async (_binary: string, args: readonly string[]) => ({
    code: 0,
    stdout: args.some((arg) => arg.includes('am get-config'))
      ? hasHardwareKeyboard
        ? 'config: -qwerty-'
        : 'config: -nokeys-'
      : '41234\n',
    stderr: ''
  }))
  const started = ScrcpyStreamSession.start(
    {
      runner,
      sdk: { sdkRoot: 'sdk', adb: 'adb', emulator: 'emulator' },
      serial: 'test-device',
      localJarPath: 'server.jar'
    },
    callbacks
  )
  await vi.waitFor(() => expect(io.connect).toHaveBeenCalledTimes(1))
  return { video, control, server, runner, callbacks, started }
}

beforeEach(() => {
  io.spawn.mockReset()
  io.connect.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ScrcpyStreamSession video buffering', () => {
  it('accepts bytewise handshake and frames, including empty chunks and empty frames', async () => {
    const { video, callbacks, started } = await startSession()
    const header = handshake()
    for (let index = 0; index < header.length - 1; index += 1) {
      video.emit('data', header.subarray(index, index + 1))
    }
    expect(callbacks.onMeta).not.toHaveBeenCalled()
    video.emit('data', header.subarray(-1))
    const session = await started
    expect(callbacks.onMeta).toHaveBeenCalledWith({ codecId: 'h264', width: 1080, height: 2400 })
    const stream = Buffer.concat([packet(0, 1n << 63n), packet(3, (1n << 62n) | 5n)])
    for (const byte of stream) {
      video.emit('data', Buffer.alloc(0))
      video.emit('data', Buffer.from([byte]))
    }
    expect(callbacks.onFrame.mock.calls.map(([frame]) => frame)).toEqual([
      { config: true, keyFrame: false, pts: 0n, data: Buffer.alloc(0) },
      { config: false, keyFrame: true, pts: 5n, data: Buffer.alloc(3, 7) }
    ])
    session.close()
  })

  it('owns pending bytes and emitted frames independently of input chunks', async () => {
    const { video, callbacks, started } = await startSession()
    video.emit('data', handshake())
    const session = await started
    const first = packet(4)
    const second = packet(6, 456n)
    const chunk = Buffer.concat([first, second.subarray(0, 14)])
    video.emit('data', chunk)
    chunk.fill(0)
    const tail = Buffer.from(second.subarray(14))
    video.emit('data', tail)
    tail.fill(0)
    expect(callbacks.onFrame.mock.calls.map(([frame]) => frame)).toEqual([
      { config: false, keyFrame: false, pts: 123n, data: Buffer.alloc(4, 7) },
      { config: false, keyFrame: false, pts: 456n, data: Buffer.alloc(6, 7) }
    ])
    session.close()
  })

  it('emits initial metadata and frames before startup resolves', async () => {
    const { video, callbacks, started } = await startSession()
    const events: string[] = []
    callbacks.onMeta.mockImplementation(() => events.push('meta'))
    callbacks.onFrame.mockImplementation(() => events.push('frame'))
    const ready = started.then((session) => {
      events.push('ready')
      return session
    })
    video.emit('data', Buffer.concat([handshake(), packet(3), packet(5)]))
    expect(events).toEqual(['meta', 'frame', 'frame'])
    const session = await ready
    expect(events).toEqual(['meta', 'frame', 'frame', 'ready'])
    session.close()
  })

  it('fails an already started session on a corrupt batch without delivering partial results', async () => {
    const { video, callbacks, started } = await startSession()
    video.emit('data', handshake())
    const session = await started
    const corrupt = packet(0)
    corrupt.writeUInt32BE(16 * 1024 * 1024 + 1, 8)
    video.emit('data', Buffer.concat([packet(1), corrupt]))
    expect(callbacks.onFrame).not.toHaveBeenCalled()
    expect(callbacks.onError).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/desynced/))
    expect(callbacks.onClose).toHaveBeenCalledTimes(1)
    session.close()
    expect(callbacks.onClose).toHaveBeenCalledTimes(1)
  })

  it('does not resolve startup or deliver earlier frames if the first batch is desynced', async () => {
    const { video, callbacks, started, server, runner } = await startSession()
    const corrupt = packet(0)
    corrupt.writeUInt32BE(16 * 1024 * 1024 + 1, 8)
    const rejected = expect(started).rejects.toThrow(/desynced/)
    video.emit('data', Buffer.concat([handshake(), packet(1), corrupt]))
    await rejected
    expect(callbacks.onMeta).toHaveBeenCalledTimes(1)
    expect(callbacks.onFrame).not.toHaveBeenCalled()
    expect(callbacks.onError).toHaveBeenCalledTimes(1)
    expect(callbacks.onClose).toHaveBeenCalledTimes(1)
    expect(server.kill).toHaveBeenCalledTimes(1)
    expect(video.destroy).toHaveBeenCalledTimes(1)
    expect(runner).toHaveBeenLastCalledWith('adb', [
      '-s',
      'test-device',
      'forward',
      '--remove',
      'tcp:41234'
    ])
  })

  it('does not repeatedly concatenate a growing fragmented frame', async () => {
    const { video, callbacks, started } = await startSession()
    video.emit('data', handshake())
    const session = await started
    const frame = packet(1024 * 1024)
    const concat = Buffer.concat
    let concatenatedBytes = 0
    const spy = vi.spyOn(Buffer, 'concat').mockImplementation((buffers, length) => {
      concatenatedBytes += length ?? buffers.reduce((sum, part) => sum + part.length, 0)
      return concat(buffers, length)
    })
    try {
      for (let offset = 0; offset < frame.length; offset += 4096) {
        video.emit('data', frame.subarray(offset, offset + 4096))
      }
    } finally {
      spy.mockRestore()
      session.close()
    }
    expect(callbacks.onFrame).toHaveBeenCalledTimes(1)
    const data = callbacks.onFrame.mock.calls[0][0].data
    expect(Buffer.isBuffer(data)).toBe(true)
    expect(data.equals(frame.subarray(12))).toBe(true)
    expect(concatenatedBytes).toBeLessThanOrEqual(frame.length * 2)
  })
})

describe('ScrcpyStreamSession teardown', () => {
  it('removes only its allocated forward and closes its resources once', async () => {
    const { video, control, server, runner, callbacks, started } = await startSession()
    video.emit('data', handshake())
    const session = await started

    session.close()
    session.close()

    expect(runner.mock.calls.filter(([, args]) => args.includes('forward'))).toEqual([
      [
        'adb',
        ['-s', 'test-device', 'forward', 'tcp:0', expect.stringMatching(/^localabstract:scrcpy_/)]
      ],
      ['adb', ['-s', 'test-device', 'forward', '--remove', 'tcp:41234']]
    ])
    expect(video.destroy).toHaveBeenCalledTimes(1)
    expect(control.destroy).toHaveBeenCalledTimes(1)
    expect(server.kill).toHaveBeenCalledTimes(1)
    expect(callbacks.onClose).toHaveBeenCalledTimes(1)
  })
})

describe('ScrcpyStreamSession Android keyboard', () => {
  it('serializes UTF-8 paste with later keys and drops work from a closed pane', async () => {
    const { control, started, video } = await startSession()
    video.emit('data', handshake())
    const session = await started
    vi.useFakeTimers()
    const pane = new AbortController()
    const first = session.sendKeyboard({ kind: 'text', text: 'こんにちは\r\n☕', paste: true })
    const canceled = session.sendKeyboard({ kind: 'text', text: 'discard' }, pane.signal)
    const next = session.sendKeyboard({ kind: 'key', key: 'ArrowRight', shift: true })
    await vi.advanceTimersByTimeAsync(0)

    const [paste] = control.write.mock.calls.map(([packet]) => packet)
    expect(control.write).toHaveBeenCalledTimes(1)
    expect(paste[0]).toBe(9)
    expect(paste[9]).toBe(1)
    expect(paste.readUInt32BE(10)).toBe(Buffer.byteLength('こんにちは\n☕'))
    expect(paste.subarray(14).toString()).toBe('こんにちは\n☕')

    pane.abort()
    await vi.advanceTimersByTimeAsync(250)
    expect(await Promise.all([first, canceled, next])).toEqual([true, false, true])
    expect(control.write).toHaveBeenCalledTimes(2)
    const key = control.write.mock.calls[1][0]
    expect([key[0], key[1], key.readUInt32BE(2), key.readUInt32BE(10)]).toEqual([0, 0, 22, 65])
    expect([key[14], key[15], key.readUInt32BE(16), key.readUInt32BE(24)]).toEqual([0, 1, 22, 65])
    session.close()
  })

  it('sends matching hardware presses only after the keyboard is created on capable devices', async () => {
    const { control, started, video } = await startSession({ hasHardwareKeyboard: true })
    video.emit('data', handshake())
    const session = await started
    vi.useFakeTimers()
    const upper = session.sendKeyboard({
      kind: 'text',
      text: 'A',
      hardware: { usage: 4, shift: true }
    })
    const lower = session.sendKeyboard({
      kind: 'text',
      text: 'b',
      hardware: { usage: 5, shift: false }
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(control.write).toHaveBeenCalledTimes(1)
    const create = control.write.mock.calls[0][0]
    expect([create[0], create.readUInt16BE(1), create.readUInt16BE(3)]).toEqual([
      12,
      1,
      create.length - 5
    ])

    await vi.advanceTimersByTimeAsync(250)
    expect(await Promise.all([upper, lower])).toEqual([true, true])
    const reports = control.write.mock.calls.slice(1).map(([packet]) => [...packet])
    expect(reports).toEqual([
      [13, 0, 1, 0, 8, 2, 0, 4, 0, 0, 0, 0, 0, 13, 0, 1, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0],
      [13, 0, 1, 0, 8, 0, 0, 5, 0, 0, 0, 0, 0, 13, 0, 1, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0]
    ])
    session.close()
  })

  it('injects the matching text on a device without a hardware keyboard', async () => {
    const { control, started, video } = await startSession()
    video.emit('data', handshake())
    const session = await started
    await expect(
      session.sendKeyboard({ kind: 'text', text: 'A', hardware: { usage: 4, shift: true } })
    ).resolves.toBe(true)
    expect(control.write.mock.calls.map(([packet]) => [...packet])).toEqual([[1, 0, 0, 0, 1, 65]])
    session.close()
    await expect(session.sendKeyboard({ kind: 'text', text: 'B' })).resolves.toBe(false)
  })
})
