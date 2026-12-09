import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { spawnRustDaemonPty } from './rust-pty-host-client'

const { spawnProcess } = vi.hoisted(() => ({ spawnProcess: vi.fn() }))
vi.mock('@quirky/process-host', () => ({ spawnProcess }))

const hostPath = '/slot/bin/quirky-terminal-host'
const options = { cwd: '/slot', cols: 80, rows: 24, name: 'xterm-256color', env: {} }

type TestBridge = EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  requests: Buffer[]
}

let child: TestBridge | undefined

afterEach(() => {
  child?.emit('close', 0, null)
  child = undefined
  spawnProcess.mockReset()
})

function bridge(): TestBridge {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const requests: Buffer[] = []
  stdin.on('data', (frame: Buffer) => requests.push(frame))
  const transport = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr: new PassThrough(),
    requests
  })
  child = transport
  spawnProcess.mockReturnValue(transport)
  return transport
}

function hostFrame(kind: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(5)
  header.writeUInt32BE(payload.length)
  header[4] = kind
  return Buffer.concat([header, payload])
}

function hostJson(message: object): Buffer {
  return hostFrame(0x81, Buffer.from(JSON.stringify(message)))
}

function hostData(ptyId: number, payload: Buffer): Buffer {
  const prefix = Buffer.alloc(8)
  prefix.writeUInt32BE(ptyId)
  return hostFrame(0x82, Buffer.concat([prefix, payload]))
}

it('delivers split UTF-8 output before an exit received alongside the spawn reply', async () => {
  const host = bridge()
  const pending = spawnRustDaemonPty(hostPath, '/bin/sh', [], options)
  const emoji = Buffer.from('🐙')
  const events = Buffer.concat([
    hostJson({ id: 1, ok: true, payload: { pid: 1234, ptsName: '/dev/ttys001' } }),
    hostData(1, emoji.subarray(0, 2)),
    hostData(1, emoji.subarray(2)),
    hostJson({ event: 'exit', ptyId: 1, exitCode: 7, signal: null })
  ])
  host.stdout.write(events.subarray(0, 3))
  host.stdout.write(events.subarray(3, 11))
  host.stdout.write(events.subarray(11))

  const pty = await pending
  const seen: Array<string | number> = []
  pty.onData((data) => seen.push(data))
  pty.onExit(({ exitCode }) => seen.push(exitCode))
  await Promise.resolve()
  expect(seen).toEqual(['🐙', 7])
  expect(host.stdin.writableEnded).toBe(true)
})

it('disposes a cancelled pending PTY without disturbing its neighbor on the bridge', async () => {
  const host = bridge()
  const controller = new AbortController()
  const cancelled = spawnRustDaemonPty(hostPath, '/bin/sh', [], {
    ...options,
    signal: controller.signal
  })
  const neighbor = spawnRustDaemonPty(hostPath, '/bin/sh', [], {
    ...options,
    env: { HOME: '/profile', BUN_BE_BUN: '1', QUIRKY_TERMINAL_HOST_BIN: hostPath }
  })
  controller.abort(new Error('cancelled'))
  await expect(cancelled).rejects.toThrow('cancelled')
  const [, neighborSpawn, dispose] = host.requests
  expect(JSON.parse(neighborSpawn.toString('utf8', 5)).env).toEqual([['HOME', '/profile']])
  expect(JSON.parse(dispose.toString('utf8', 5))).toEqual({ op: 'dispose', ptyId: 1 })

  host.stdout.write(hostJson({ id: 1, ok: true, payload: { pid: 1234 } }))
  host.stdout.write(hostJson({ id: 2, ok: true, payload: { pid: 1235 } }))
  const pty = await neighbor
  const output: string[] = []
  pty.onData((data) => output.push(data))
  host.stdout.write(hostData(1, Buffer.from('late')))
  host.stdout.write(hostData(2, Buffer.from('live')))
  expect(output).toEqual(['live'])

  pty.write(Buffer.from([0, 0xff]))
  const frame = host.requests.at(-1)!
  expect(frame.readUInt32BE()).toBe(6)
  expect(frame[4]).toBe(0x02)
  expect(frame.readUInt32BE(5)).toBe(2)
  expect(frame.subarray(9)).toEqual(Buffer.from([0, 0xff]))
  pty.destroy()
  expect(host.stdin.writableEnded).toBe(true)
})
