import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { DaemonClient } from './client'
import type {
  ProviderRelayAttachResult,
  ProviderRelayListResult,
  ProviderRelaySpawnResult
} from './daemon-provider-relay-protocol'
import { DaemonServer } from './daemon-server'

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
        keepAcpPrompt: true as const
      }
    }
    const retry = { chatKey: launch.chatKey, retry: true }
    await expect(first.request('relaySpawn', retry)).resolves.toMatchObject({
      spawnError: { code: 'RELAY_LAUNCH_UNKNOWN' }
    })
    const [spawn, joined] = await Promise.all([
      first.request<ProviderRelaySpawnResult>('relaySpawn', launch),
      first.request<ProviderRelaySpawnResult>('relaySpawn', {
        ...launch,
        spec: { ...launch.spec, args: ['-e', 'process.exit(23)'] }
      })
    ])
    if (!('relayId' in spawn)) {
      throw new Error(`Provider launch did not succeed: ${JSON.stringify(spawn)}`)
    }
    const { relayId, pid } = spawn
    expect(joined).toEqual(spawn)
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
  } finally {
    first.disconnect()
    second.disconnect()
    await server.shutdown()
    await rm(dir, { recursive: true, force: true })
  }
}, 20_000)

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
  const uncertain = name(uncertainPid)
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
      [dead, `${dead}.line`, `${dead}.compact`, live, uncertain, unrelated].map((file) =>
        writeFile(join(directory, file), file)
      )
    )
    await writeFile(target, 'keep')
    await symlink(target, join(directory, link))
    await server.start()
    await vi.waitFor(async () => {
      expect((await readdir(directory)).sort()).toEqual([link, live, uncertain, unrelated].sort())
    })
    await expect(readFile(target, 'utf8')).resolves.toBe('keep')
  } finally {
    probe.mockRestore()
    await server.shutdown()
    await rm(dir, { recursive: true, force: true })
  }
})
