import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { connectProviderRelayChannel } from '../provider-relay/connect-provider-relay-channel'
import type { ProviderRelayChannel } from '../provider-relay/provider-relay-channel'
import compatibilityJson from '../../shared/local-build-compatibility-contract.json'
import { LOCAL_BUILD_COMPATIBILITY_CONTRACT } from '../../shared/local-build-compatibility-contract'
import { DaemonClient } from './client'
import { selectDaemonEndpoint } from './daemon-endpoint-generation'
import type {
  ProviderRelayAttachResult,
  ProviderRelayListResult,
  ProviderRelaySpawnResult
} from './daemon-provider-relay-protocol'
import { DaemonServer } from './daemon-server'
import { getDaemonRuntimeDir } from './daemon-launch-paths'
import { getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { PREVIOUS_DAEMON_PROTOCOL_VERSIONS, PROTOCOL_VERSION } from './types'

let profile: string
vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => profile })
}))

const provider = `
const { watchFile, unwatchFile } = require('node:fs')
const path = process.argv[1]
watchFile(path, { interval: 20 }, (stat) => {
  if (!stat.size) return
  unwatchFile(path)
  process.stdout.write('while disconnected\\n')
})
process.stdin.resume()
process.stdout.write('ready ' + process.pid + '\\n')
`

it('keeps one chat agent across concurrent launches, retries, and reconnect', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'q-relay-'))
  const gate = join(dir, 'continue')
  const socketPath = join(dir, 'daemon.sock')
  const tokenPath = join(dir, 'daemon.token')
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    spawnSubprocess: () => {
      throw new Error('A provider relay must not spawn a PTY')
    }
  })
  const first = new DaemonClient({ socketPath, tokenPath })
  const second = new DaemonClient({ socketPath, tokenPath })
  try {
    await writeFile(gate, '')
    await server.start()
    await first.ensureConnected()
    expect(first.getDaemonIdentity()?.providerRelayAcp).toBe(true)
    const launch = {
      chatKey: 'test-chat',
      spec: {
        command: process.execPath,
        args: ['-e', provider, gate],
        cwd: dir,
        env: {},
        exclusiveSessionId: 'session-1',
        keepAcpPrompt: true as const
      }
    }
    const retry = { chatKey: launch.chatKey, retry: true }
    await expect(first.request('relaySpawn', retry)).resolves.toMatchObject({
      spawnError: { code: 'RELAY_LAUNCH_UNKNOWN' }
    })
    const successor = { ...launch, chatKey: 'new-launch-key' }
    const [spawn, joined, competing] = await Promise.all([
      first.request<ProviderRelaySpawnResult>('relaySpawn', launch),
      first.request<ProviderRelaySpawnResult>('relaySpawn', {
        ...launch,
        spec: { ...launch.spec, args: ['-e', 'process.exit(23)'] }
      }),
      first.request<ProviderRelaySpawnResult>('relaySpawn', successor)
    ])
    if (!('relayId' in spawn)) {
      throw new Error(`Provider launch did not succeed: ${JSON.stringify(spawn)}`)
    }
    const { relayId, pid } = spawn
    expect(joined).toEqual(spawn)
    expect(competing).toMatchObject({ spawnError: { code: 'RELAY_CHAT_BUSY' } })
    await expect(first.request('relaySpawn', successor)).resolves.toMatchObject({
      spawnError: { code: 'RELAY_CHAT_BUSY' }
    })
    await expect(first.request('relaySpawn', retry)).resolves.toEqual(spawn)
    const event = (seq: number, line: string) => ({
      type: 'event',
      event: 'relayData',
      sessionId: relayId,
      payload: { seq, line }
    })
    const firstEvents: unknown[] = []
    first.onEvent((frame) => firstEvents.push(frame))
    await first.request('relayAttach', { relayId, fromSeq: 0 })
    await vi.waitFor(() => expect(firstEvents).toContainEqual(event(1, `ready ${pid}`)))
    await first.request('relayAck', { relayId, seq: 1 })
    await first.request('relayWrite', {
      relayId,
      data: '{"jsonrpc":"2.0","id":12,"method":"session/prompt","params":{}}\n'
    })
    first.disconnect()

    await writeFile(gate, 'continue')
    await second.ensureConnected()
    await vi.waitFor(async () => {
      const census = await second.request<ProviderRelayListResult>('relayList', undefined)
      expect(census.relays).toEqual([
        expect.objectContaining({ relayId, pid, attached: false, nextSeq: 3, exit: null })
      ])
    })
    await expect(second.request('shutdownIfIdle', undefined)).resolves.toEqual({ retiring: false })
    await expect(second.request('shutdown', { killSessions: true })).resolves.toEqual({
      relaysKept: true
    })

    const secondEvents: unknown[] = []
    second.onEvent((frame) => secondEvents.push(frame))
    const attached = await second.request<ProviderRelayAttachResult>('relayAttach', {
      relayId,
      fromSeq: 1
    })
    expect(attached.acpPrompt).toEqual({ requestId: 12 })
    await vi.waitFor(() => expect(secondEvents).toContainEqual(event(2, 'while disconnected')))
    expect(
      secondEvents.filter(
        (frame) =>
          typeof frame === 'object' &&
          frame !== null &&
          'event' in frame &&
          frame.event === 'relayData'
      )
    ).toEqual([event(2, 'while disconnected')])
    await second.request('relayClose', { relayId })
    await expect(second.request('relaySpawn', retry)).resolves.toEqual(spawn)
    await expect(second.request('listSessions', undefined)).resolves.toEqual({
      sessions: [],
      liveRelays: 0,
      runningRelays: 0
    })
    await expect(second.request('relaySpawn', successor)).resolves.toMatchObject({
      relayId: expect.any(String)
    })
  } finally {
    first.disconnect()
    second.disconnect()
    await server.shutdown()
    await rm(dir, { recursive: true, force: true })
  }
}, 20_000)

it.each([52, 53, PROTOCOL_VERSION])(
  'starts the current daemon without replacing the v%i chat owner',
  async (legacyProtocol) => {
    profile = await mkdtemp(join(tmpdir(), 'qru-'))
    const runtime = getDaemonRuntimeDir()
    const gate = join(profile, 'continue')
    const sameWire = legacyProtocol === PROTOCOL_VERSION
    const settings = (version: number, generation?: number) => ({
      socketPath: getDaemonSocketPath(runtime, generation),
      tokenPath: getDaemonTokenPath(runtime, generation),
      protocolVersion: version,
      spawnSubprocess: () => {
        throw new Error('A provider relay must not spawn a PTY')
      }
    })
    if (sameWire) {
      selectDaemonEndpoint(runtime, '2026.1209.0')
    }
    const previous = new DaemonServer(
      settings(legacyProtocol, sameWire ? undefined : legacyProtocol)
    )
    let before: ProviderRelayChannel | null = null
    let after: ProviderRelayChannel | null = null
    let recovered: ProviderRelayChannel | null = null
    let current: DaemonServer | undefined
    try {
      await writeFile(gate, '')
      await previous.start()
      before = await connectProviderRelayChannel(legacyProtocol)
      if (!before) {
        throw new Error('Expected the previous relay endpoint')
      }
      expect(before.supportsKeptSpawns).toBe(legacyProtocol >= 53)
      expect(before.supportsAcpPrompt).toBe(legacyProtocol >= 53)
      const launch = {
        command: process.execPath,
        args: ['-e', provider, gate],
        cwd: profile,
        env: {}
      }
      const original = await before.spawn(launch, 'before-update')
      if (!('relayId' in original)) {
        throw new Error('Could not start the provider in the previous daemon')
      }
      const { relayId, pid } = original
      const sink = { line: vi.fn(), exit: vi.fn(), ackWanted: vi.fn(), disconnected: vi.fn() }
      before.bind(relayId, sink)
      await before.attach(relayId, 0)
      await vi.waitFor(() => expect(sink.line).toHaveBeenCalledWith('relayData', 1, `ready ${pid}`))
      await before.ack(relayId, 1)
      before.disconnect()
      await writeFile(gate, 'continue')

      selectDaemonEndpoint(runtime, '2026.1210.0')
      current = new DaemonServer(settings(PROTOCOL_VERSION))
      await current.start()
      after = await connectProviderRelayChannel()
      const exactOwner = await connectProviderRelayChannel(
        legacyProtocol,
        undefined,
        before.daemonInstance
      )
      recovered = exactOwner
      if (!after || !exactOwner) {
        throw new Error('Both daemon generations must still be available')
      }
      expect(after.daemonInstance).not.toBe(before.daemonInstance)
      expect(after.supportsKeptSpawns).toBe(true)
      expect(after.supportsAcpPrompt).toBe(true)
      expect(exactOwner.daemonInstance).toBe(before.daemonInstance)
      expect((await after.list()).relays).toEqual([])
      await vi.waitFor(async () => {
        expect((await exactOwner.list()).relays).toEqual([
          expect.objectContaining({ relayId, pid, attached: false, nextSeq: 3, exit: null })
        ])
      })
      const replay = { ...sink, line: vi.fn() }
      exactOwner.bind(relayId, replay)
      await exactOwner.attach(relayId, 1)
      expect(replay.line.mock.calls).toEqual([['relayData', 2, 'while disconnected']])
      const newChat = await after.spawn(
        { ...launch, args: ['-e', 'process.stdin.resume()'] },
        'after-update'
      )
      expect(newChat).toMatchObject({ daemonInstance: after.daemonInstance })
      expect((await exactOwner.list()).relays.map((relay) => relay.relayId)).toEqual([relayId])
    } finally {
      before?.disconnect()
      after?.disconnect()
      recovered?.disconnect()
      await Promise.all([current?.shutdown(), previous.shutdown()])
      selectDaemonEndpoint(runtime, null)
      await rm(profile, { recursive: true, force: true })
    }
  },
  20_000
)

it('packages the new launch epoch and keeps previous daemon endpoints attachable', () => {
  for (const contract of [compatibilityJson, LOCAL_BUILD_COMPATIBILITY_CONTRACT]) {
    expect(contract.daemonProtocolVersion).toBe(PROTOCOL_VERSION)
    expect(contract.attachableDaemonProtocolVersions).toEqual([
      ...PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
      PROTOCOL_VERSION
    ])
  }
})

it('sweeps only dead-owner spool files on daemon startup, without preparing providers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'q-relay-'))
  const server = new DaemonServer({
    socketPath: join(dir, 'daemon.sock'),
    tokenPath: join(dir, 'daemon.token'),
    spawnSubprocess: () => {
      throw new Error('Startup sweep must not spawn a PTY')
    }
  })
  const directory = join(dir, 'chat-relay')
  const deadPid = 0x7fffffff
  const livePid = deadPid - 1
  const uncertainPid = deadPid - 2
  const name = (pid: number) => `r-${pid}-${randomUUID()}.ndjson`
  const dead = name(deadPid)
  const live = name(livePid)
  const anotherLive = name(livePid)
  const uncertain = name(uncertainPid)
  const anotherUncertain = name(uncertainPid)
  const link = name(deadPid)
  const unrelated = `${name(deadPid)}.other`
  const target = join(dir, 'keep')
  const kill = process.kill.bind(process)
  const probe = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === deadPid || pid === livePid || pid === uncertainPid) {
      expect(signal).toBe(0)
      if (pid === livePid) {
        return true
      }
      throw Object.assign(new Error('PID probe failed'), {
        code: pid === deadPid ? 'ESRCH' : 'EPERM'
      })
    }
    return kill(pid, signal)
  })
  try {
    await mkdir(directory, { mode: 0o700 })
    await Promise.all(
      [
        dead,
        `${dead}.line`,
        `${dead}.compact`,
        live,
        anotherLive,
        uncertain,
        anotherUncertain,
        unrelated
      ].map((file) => writeFile(join(directory, file), file))
    )
    await writeFile(target, 'keep')
    await symlink(target, join(directory, link))
    await server.start()
    await vi.waitFor(async () => {
      expect((await readdir(directory)).sort()).toEqual(
        [link, live, anotherLive, uncertain, anotherUncertain, unrelated].sort()
      )
    })
    await expect(readFile(target, 'utf8')).resolves.toBe('keep')
    const probes = probe.mock.calls.map(([pid]) => pid)
    expect(probes.filter((pid) => pid === livePid)).toHaveLength(1)
    expect(probes.filter((pid) => pid === uncertainPid)).toHaveLength(1)
  } finally {
    probe.mockRestore()
    await server.shutdown()
    await rm(dir, { recursive: true, force: true })
  }
})
