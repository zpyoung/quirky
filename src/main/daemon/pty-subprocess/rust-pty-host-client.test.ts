import '../mock-descendant-sweep'
import { createHash } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { rmSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@quirky/process-host'
import { UNVERIFIED_PROCESS_EXIT_CODE } from '../../../shared/terminal-exit-cause'
import { DaemonClient } from '../client'
import { DaemonPtyAdapter } from '../daemon-pty-adapter'
import { startDaemonAdapterHarness } from '../daemon-pty-adapter-test-harness'
import { TerminalHost } from '../terminal-host'
import { createDaemonPtySubprocessHandle } from './subprocess-handle'
import { withDaemonPtyOwner } from './pty-owner-backend'
import { consumeDaemonTerminalHostEnvironment } from './standalone-terminal-host-path'
import { spawnRustDaemonPty } from './rust-pty-host-client'

const { runProcess, spawnProcess } = vi.hoisted(() => ({
  runProcess: vi.fn(),
  spawnProcess: vi.fn()
}))
vi.mock('@quirky/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess,
  spawnProcess
}))
const { nodeSpawn } = vi.hoisted(() => ({ nodeSpawn: vi.fn() }))
vi.mock('node-pty', () => ({ spawn: nodeSpawn }))

const hostPath = '/slot/bin/quirky-terminal-host'
const options = { cwd: '/slot', cols: 80, rows: 24, name: 'xterm-256color', env: {} }

type TestBridge = EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  requests: Buffer[]
  kill(signal: NodeJS.Signals): void
}

const bridges = new Set<TestBridge>()

afterEach(() => {
  for (const host of bridges) {
    host.emit('close', 0, null)
  }
  bridges.clear()
  vi.unstubAllEnvs()
  spawnProcess.mockReset()
  runProcess.mockReset()
})

function bridge(pingReply: object | null = { pong: true, protocol: 'pty-bridge-v1' }): TestBridge {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const requests: Buffer[] = []
  stdin.on('data', (frame: Buffer) => {
    if (frame[4] === 1 && JSON.parse(frame.toString('utf8', 5)).op === 'ping') {
      if (pingReply) {
        stdout.write(hostJson({ id: 0, ok: true, payload: pingReply }))
      }
    } else {
      requests.push(frame)
    }
  })
  const emitter = new EventEmitter()
  const transport = Object.assign(emitter, {
    stdin,
    stdout,
    stderr: new PassThrough(),
    requests,
    kill(signal: NodeJS.Signals) {
      stdin.emit('error', new Error('broken pipe'))
      emitter.emit('exit', null, signal)
    }
  })
  bridges.add(transport)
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

function hostData(ptyId: number, payload: Buffer, pgid = 0): Buffer {
  const prefix = Buffer.alloc(8)
  prefix.writeUInt32BE(ptyId)
  prefix.writeInt32BE(pgid, 4)
  return hostFrame(0x82, Buffer.concat([prefix, payload]))
}

it.each(['exit', 'input', 'output', 'stale'] as const)(
  'settles a positively registered foreground watch on %s without retiring the PTY',
  async (outcome) => {
    const host = bridge({
      pong: true,
      protocol: 'pty-bridge-v1',
      foregroundExitWatchRegistration: true
    })
    const pending = spawnRustDaemonPty(hostPath, '/bin/sh', [], options)
    await Promise.resolve()
    host.stdout.write(hostJson({ id: 1, ok: true, payload: { pid: 1234 } }))
    const pty = await pending
    const ptyExit = vi.fn()
    pty.onExit(ptyExit)
    const watch = pty.watchForegroundExit('codex', new AbortController().signal)
    const identity = {
      root: { pid: 1234, startIdentity: 123456 },
      process: { pid: 2345, startIdentity: 123457 },
      incarnation: 1
    }
    host.stdout.write(
      hostJson({
        id: 2,
        ok: true,
        payload: {
          ptyId: 1,
          alive: true,
          fgPgid: 2345,
          foregroundProcess: 'codex',
          observation: identity
        }
      })
    )
    await Promise.resolve()
    host.stdout.write(hostJson({ id: 3, ok: true, payload: { armed: true, identity } }))
    const armed = await watch
    if (!armed) {
      throw new Error('Expected a registration for the current foreground job')
    }
    if (outcome === 'input') {
      pty.write('input')
    } else if (outcome === 'output') {
      host.stdout.write(hostData(1, Buffer.from('replacement prompt'), 1234))
      const seen: string[] = []
      pty.onData((data) => seen.push(data))
      expect(seen).toEqual(['replacement prompt'])
    }
    host.stdout.write(
      hostJson({
        id: 3,
        ok: true,
        payload: {
          observed: true,
          identity: outcome === 'stale' ? { ...identity, incarnation: 2 } : identity
        }
      })
    )
    await expect(armed.result).resolves.toBe(outcome === 'exit')
    expect(ptyExit).not.toHaveBeenCalled()
    if (outcome !== 'exit') {
      const frame = host.requests.at(-1)!
      expect(JSON.parse(frame.toString('utf8', 5))).toEqual({
        op: 'cancelForegroundExit',
        ptyId: 1,
        watchId: 3
      })
    }
    pty.destroy()
    expect(host.stdin.writableEnded).toBe(true)
  }
)

it('does not send an unknown watch opcode to a native owner without registration support', async () => {
  const host = bridge({ pong: true, protocol: 'pty-bridge-v1', foregroundExitWatch: true })
  const pending = spawnRustDaemonPty(hostPath, '/bin/sh', [], options)
  await Promise.resolve()
  host.stdout.write(hostJson({ id: 1, ok: true, payload: { pid: 1234 } }))
  const pty = await pending
  await expect(pty.watchForegroundExit('codex', new AbortController().signal)).resolves.toBeNull()
  expect(host.requests).toHaveLength(1)
  pty.destroy()
})

it('delivers split UTF-8 output before an exit received alongside the spawn reply', async () => {
  const host = bridge()
  const pending = spawnRustDaemonPty(hostPath, '/bin/sh', [], options)
  await Promise.resolve()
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
  const seen: (string | number)[] = []
  pty.onData((data) => seen.push(data))
  pty.onExit(({ exitCode }) => seen.push(exitCode))
  await Promise.resolve()
  expect(seen).toEqual(['🐙', 7])
  expect(host.stdin.writableEnded).toBe(true)
})

it('disposes a cancelled pending PTY without disturbing its neighbor on the bridge', async () => {
  vi.stubEnv('BUN_BE_BUN', '1')
  vi.stubEnv('QUIRKY_TERMINAL_HOST_BIN', hostPath)
  vi.stubEnv('QUIRKY_USER_DATA_PATH', '/profile')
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
  await Promise.resolve()
  controller.abort(new Error('cancelled'))
  await expect(cancelled).rejects.toThrow('cancelled')
  const hostEnv = spawnProcess.mock.calls[0]?.[0].env
  expect(hostEnv).toHaveProperty('QUIRKY_USER_DATA_PATH', '/profile')
  expect(hostEnv).not.toHaveProperty('BUN_BE_BUN')
  expect(hostEnv).not.toHaveProperty('QUIRKY_TERMINAL_HOST_BIN')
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

function startRustDaemonBridge(host: TestBridge) {
  return startDaemonAdapterHarness(async ({ sessionId }) => {
    const pending = spawnRustDaemonPty(hostPath, '/fixture/terminal', [], options)
    await Promise.resolve()
    host.stdout.write(hostJson({ id: 1, ok: true, payload: { pid: 999_999_999 } }))
    return createDaemonPtySubprocessHandle({
      process: await pending,
      sessionId,
      shellPath: '/fixture/terminal',
      spawnCwd: options.cwd,
      env: options.env,
      startupCommandDeliveredInShellArgs: false,
      reportsChildExitStatus: true,
      startupAgentRecognition: null
    })
  })
}

it('legacy native readers get the same frames once, without claiming native admission', async () => {
  const host = bridge()
  const fixture = await startRustDaemonBridge(host)
  const respawn = vi.fn(async () => {})
  const adapter = new DaemonPtyAdapter({
    socketPath: fixture.socketPath,
    tokenPath: fixture.tokenPath,
    respawn
  })
  const unavailable = vi.fn()
  const exit = vi.fn()
  adapter.onWriteUnavailable(unavailable)
  adapter.onExit(exit)
  try {
    const { id } = await adapter.spawn({ cols: 80, rows: 24 })
    const cap = 16 * 1024 * 1024
    const framePayload = 64 * 1024
    const framePrefix = 9
    const seed = 'A'.repeat(254 * framePayload)
    const stdioOnly = {
      outcome: 'unverifiable',
      reason: 'native_admission_unavailable',
      bytesHandedToTransport: true
    }
    const refused = { outcome: 'refused', reason: 'transport_queue_full' }

    host.stdin.cork()
    const receivedBeforeStall = host.requests.length
    await expect(adapter.writeWithSettlement(id, seed)).resolves.toEqual(stdioOnly)
    const alreadyQueued = 254 * (framePayload + framePrefix)
    expect(host.stdin.writableLength).toBe(alreadyQueued)

    // The first frame fits; the full UTF-8 write exceeds the remaining space by one byte.
    const boundaryBytes = cap - alreadyQueued - 2 * framePrefix
    const overflow = `${'λ'.repeat(boundaryBytes / 2)}X`
    await expect(adapter.writeWithSettlement(id, overflow)).resolves.toEqual(refused)
    expect(host.stdin.writableLength).toBe(alreadyQueued)

    const boundary = `${'B'.repeat(framePayload - 1)}λ${'C'.repeat(boundaryBytes - framePayload - 1)}`
    await expect(adapter.writeWithSettlement(id, boundary)).resolves.toEqual(stdioOnly)
    expect(host.stdin.writableLength).toBe(cap)
    await expect(adapter.writeWithSettlement(id, 'N')).resolves.toEqual(refused)
    expect(host.requests).toHaveLength(receivedBeforeStall)
    expect(host.stdin.writableLength).toBe(cap)

    const drained = once(host.stdin, 'drain')
    host.stdin.uncork()
    await drained
    expect(host.stdin.writableLength).toBe(0)
    const next = 'Δ'
    await expect(adapter.writeWithSettlement(id, next)).resolves.toEqual(stdioOnly)

    const writes = host.requests.filter((frame) => frame[4] === 2)
    expect(host.requests.slice(receivedBeforeStall)).toEqual(writes)
    expect(writes).toHaveLength(257)
    const received = createHash('sha256')
    for (const frame of writes) {
      expect(frame.readUInt32BE(0)).toBe(frame.length - 5)
      expect(frame.readUInt32BE(5)).toBe(1)
      received.update(frame.subarray(framePrefix))
    }
    expect(received.digest('hex')).toBe(
      createHash('sha256').update(seed).update(boundary).update(next).digest('hex')
    )
    expect(unavailable).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
    expect(respawn).not.toHaveBeenCalled()
  } finally {
    host.stdin.uncork()
    host.stdout.write(hostJson({ event: 'exit', ptyId: 1, exitCode: 0 }))
    adapter.dispose()
    fixture.adapter.dispose()
    await fixture.server.shutdown()
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

it('refuses a negotiated frame one byte over remaining stdio capacity before handoff', async () => {
  const host = bridge({ pong: true, protocol: 'pty-bridge-v1', stdioWriteReceiptV1: true })
  const fixture = await startRustDaemonBridge(host)
  const legacy = new DaemonClient({ socketPath: fixture.socketPath, tokenPath: fixture.tokenPath })
  try {
    const { id } = await fixture.adapter.spawn({ cols: 80, rows: 24 })
    await legacy.ensureConnected()
    host.stdin.cork()
    const receivedBeforeStall = host.requests.length
    const framePayload = 64 * 1024
    const seed = 'A'.repeat(255 * framePayload)
    await expect(legacy.request('write', { sessionId: id, data: seed })).resolves.toEqual({})
    const queued = 255 * (framePayload + 9)
    expect(host.stdin.writableLength).toBe(queued)
    const overflow = 'X'.repeat(16 * 1024 * 1024 - queued - 17 + 1)
    await expect(fixture.adapter.writeWithSettlement(id, overflow)).resolves.toEqual({
      outcome: 'refused',
      reason: 'transport_queue_full'
    })
    expect(host.stdin.writableLength).toBe(queued)
    expect(host.requests).toHaveLength(receivedBeforeStall)

    const drained = once(host.stdin, 'drain')
    host.stdin.uncork()
    await drained
    const writes = host.requests.slice(receivedBeforeStall)
    expect(writes).toHaveLength(255)
    const received = createHash('sha256')
    for (const frame of writes) {
      expect(frame[4]).toBe(0x02)
      received.update(frame.subarray(9))
    }
    expect(received.digest('hex')).toBe(createHash('sha256').update(seed).digest('hex'))
  } finally {
    host.stdin.uncork()
    host.stdout.write(hostJson({ event: 'exit', ptyId: 1, exitCode: 0 }))
    legacy.disconnect()
    fixture.adapter.dispose()
    await fixture.server.shutdown()
    rmSync(fixture.dir, { recursive: true, force: true })
  }
})

it.each(['timeout', 'lost'] as const)(
  'correlates native admission and never resends after a %s receipt',
  async (loss) => {
    const host = bridge({ pong: true, protocol: 'pty-bridge-v1', stdioWriteReceiptV1: true })
    const fixture = await startRustDaemonBridge(host)
    const adapter = fixture.adapter
    try {
      const { id } = await adapter.spawn({ cols: 80, rows: 24 })
      const legacyFrame = once(host.stdin, 'data')
      expect(adapter.write(id, 'legacy')).toBe(true)
      const [legacy] = await legacyFrame
      expect(legacy).toEqual(hostFrame(0x02, Buffer.from('\0\0\0\x01legacy')))

      const submit = async (data: string) => {
        const outgoing = once(host.stdin, 'data')
        const result = adapter.writeWithSettlement(id, data)
        const [frame] = await outgoing
        if (!Buffer.isBuffer(frame)) {
          throw new Error('Expected a binary native command')
        }
        expect(frame[4]).toBe(0x04)
        expect(frame.readUInt32BE()).toBe(12 + Buffer.byteLength(data))
        expect(frame.readUInt32BE(13)).toBe(1)
        expect(frame.subarray(17)).toEqual(Buffer.from(data))
        return { requestId: Number(frame.readBigUInt64BE(5)), result }
      }
      const reply = (requestId: number, writeAdmission: string) => {
        host.stdout.write(hostJson({ id: requestId, ok: true, payload: { writeAdmission } }))
      }
      const refused = await submit(`${'A'.repeat(65_535)}λB`)
      reply(refused.requestId, 'queueFull')
      await expect(refused.result).resolves.toEqual({
        outcome: 'refused',
        reason: 'transport_queue_full'
      })
      const accepted = await submit('after refusal')
      reply(accepted.requestId, 'accepted')
      await expect(accepted.result).resolves.toEqual({ outcome: 'accepted' })

      if (loss === 'timeout') {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      }
      const ambiguous = await submit('no second handoff')
      if (loss === 'timeout') {
        await vi.advanceTimersByTimeAsync(5_000)
        vi.useRealTimers()
      } else {
        host.stdin.destroy(new Error('fixture input lost'))
      }
      await expect(ambiguous.result).resolves.toEqual({
        outcome: 'unverifiable',
        reason: loss === 'timeout' ? 'settlement_timeout' : 'transport_settlement_lost',
        bytesHandedToTransport: true
      })
      reply(ambiguous.requestId, 'accepted')
      if (loss === 'timeout') {
        const next = await submit('separate input')
        expect(next.requestId).not.toBe(ambiguous.requestId)
        reply(next.requestId, 'accepted')
        await expect(next.result).resolves.toEqual({ outcome: 'accepted' })
      }
      const writes = host.requests.filter((frame) => frame[4] === 0x02 || frame[4] === 0x04)
      expect(writes.map((frame) => frame.toString('utf8', frame[4] === 0x02 ? 9 : 17))).toEqual([
        'legacy',
        `${'A'.repeat(65_535)}λB`,
        'after refusal',
        'no second handoff',
        ...(loss === 'timeout' ? ['separate input'] : [])
      ])
    } finally {
      vi.useRealTimers()
      host.stdout.write(hostJson({ event: 'exit', ptyId: 1, exitCode: 0 }))
      adapter.dispose()
      await fixture.server.shutdown()
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  }
)

it('does not start the packaged Rust host when its signing requirement is rejected', async () => {
  runProcess
    .mockResolvedValueOnce({ code: 0, stderr: 'TeamIdentifier=AAAAAAAAAA\n' })
    .mockResolvedValueOnce({ code: 1, stderr: 'code failed to satisfy specified requirement' })

  await expect(
    spawnRustDaemonPty(hostPath, '/bin/sh', [], { ...options, verifyInstalledSignature: true })
  ).rejects.toThrow('Packaged Rust terminal host failed signing verification')
  expect(spawnProcess).not.toHaveBeenCalled()
})

it('recovers from a killed shared host without overwriting a buffered verified exit', async () => {
  const original = bridge()
  const terminal = new TerminalHost({
    spawnSubprocess: async ({ sessionId }) =>
      createDaemonPtySubprocessHandle({
        process: await spawnRustDaemonPty(hostPath, '/bin/sh', [], options),
        sessionId,
        shellPath: '/bin/sh',
        spawnCwd: options.cwd,
        env: options.env,
        startupCommandDeliveredInShellArgs: false,
        reportsChildExitStatus: true,
        startupAgentRecognition: null
      })
  })
  const lost = {
    sessionId: 'lost',
    cols: 80,
    rows: 24,
    streamClient: { onData: vi.fn(), onExit: vi.fn() }
  }
  const verified = {
    ...lost,
    sessionId: 'verified',
    streamClient: { onData: vi.fn(), onExit: vi.fn() }
  }
  const fresh = { ...lost, sessionId: 'fresh' }
  try {
    const openLost = terminal.createOrAttach(lost)
    const openVerified = terminal.createOrAttach(verified)
    await Promise.resolve()
    original.stdout.write(hostJson({ id: 1, ok: true, payload: { pid: 1234 } }))
    original.stdout.write(hostJson({ id: 2, ok: true, payload: { pid: 1235 } }))
    const [lostSession, verifiedSession] = await Promise.all([openLost, openVerified])
    const pending = expect(terminal.createOrAttach(fresh)).rejects.toThrow('broken pipe')
    // Break the pipe after the request was submitted, not while the caller awaits readiness.
    await Promise.resolve()

    original.kill('SIGKILL')
    const replacement = bridge()
    const openFresh = terminal.createOrAttach({ ...fresh, sessionId: 'fresh-during-drain' })
    await Promise.resolve()
    expect(replacement.requests[0]).toBeDefined()
    replacement.stdout.write(hostJson({ id: 1, ok: true, payload: { pid: 2234 } }))

    // The OS can report the broken input pipe before delivering stdout already in flight.
    original.stdout.write(hostJson({ event: 'exit', ptyId: 2, exitCode: 7 }))
    original.stdout.end()
    await pending
    original.emit('close', null, 'SIGKILL')
    expect(await openFresh).toMatchObject({ isNew: true, pid: 2234 })
    expect(verified.streamClient.onExit.mock.calls).toEqual([
      [7, verifiedSession.incarnationId, { kind: 'exited', exitCode: 7 }]
    ])
    expect(lost.streamClient.onExit.mock.calls).toEqual([
      [
        UNVERIFIED_PROCESS_EXIT_CODE,
        lostSession.incarnationId,
        { kind: 'unknown', reason: 'stop_unverified' }
      ]
    ])
    await expect(
      terminal.inspectProcess(lost.sessionId, { expectedIncarnationId: lostSession.incarnationId })
    ).resolves.toMatchObject({
      childProcessEvidence: 'unverifiable',
      foregroundProcessEvidence: { verdict: 'unverifiable' }
    })
    await expect(terminal.createOrAttach({ ...lost, attachOnly: true })).rejects.toThrow(
      'Session not found'
    )

    const reopen = terminal.createOrAttach(lost)
    await Promise.resolve()
    replacement.stdout.write(hostJson({ id: 2, ok: true, payload: { pid: 2235 } }))
    const reopened = await reopen
    expect(reopened).toMatchObject({ isNew: true, pid: 2235 })
    expect(reopened.incarnationId).not.toBe(lostSession.incarnationId)
    const viewer = { onData: vi.fn(), onExit: vi.fn() }
    await expect(
      terminal.createOrAttach({ ...lost, streamClient: viewer, attachOnly: true })
    ).resolves.toMatchObject({ isNew: false, incarnationId: reopened.incarnationId })
    replacement.stdout.write(hostData(2, Buffer.from('replacement output')))
    expect(viewer.onData.mock.calls.map(([data]) => data).join('')).toBe('replacement output')
  } finally {
    for (const host of bridges) {
      host.emit('close', 0, null)
    }
    await terminal.dispose()
  }
})

it('uses Node only if Rust fails before receiving the shell spawn', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const bun = Object.getOwnPropertyDescriptor(process.versions, 'bun')
  Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
  Object.defineProperty(process.versions, 'bun', { configurable: true, value: undefined })
  vi.stubEnv('QUIRKY_TERMINAL_HOST_BIN', hostPath)
  const log = vi.fn()
  consumeDaemonTerminalHostEnvironment(log)
  nodeSpawn.mockReturnValue({ pid: 827 })
  try {
    const unavailable = bridge({ pong: true, protocol: 'incompatible-bridge' })
    await expect(
      withDaemonPtyOwner('/bin/sh', ['-i'], options, (owner) => owner)
    ).resolves.toMatchObject({
      backend: 'node',
      pty: { pid: 827 }
    })
    expect(unavailable.requests).toEqual([])
    expect(log).toHaveBeenCalledWith('rust-pty-host-fallback', {
      reason: expect.stringContaining('incompatible')
    })

    nodeSpawn.mockClear()
    const compatible = bridge()
    const spawn = withDaemonPtyOwner('/bin/sh', ['-i'], options, (owner) => owner)
    await Promise.resolve()
    const rejected = expect(spawn).rejects.toThrow('shell did not start')
    compatible.stdout.write(hostJson({ id: 1, ok: false, error: 'shell did not start' }))
    await rejected
    expect(nodeSpawn).not.toHaveBeenCalled()
  } finally {
    consumeDaemonTerminalHostEnvironment()
    Object.defineProperty(process, 'platform', platform)
    if (bun) {
      Object.defineProperty(process.versions, 'bun', bun)
    } else {
      Reflect.deleteProperty(process.versions, 'bun')
    }
    nodeSpawn.mockReset()
  }
})
