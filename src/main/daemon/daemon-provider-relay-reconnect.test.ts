import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { DaemonClient } from './client'
import type {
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
process.stdout.write('ready\\n')
`

it('keeps a chat agent alive with no client and replays output on reconnect', async () => {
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
    const spawn = await first.request<ProviderRelaySpawnResult>('relaySpawn', {
      chatKey: 'test-chat',
      spec: {
        command: process.execPath,
        args: ['-e', provider, gate],
        cwd: dir,
        env: {}
      }
    })
    if (!('relayId' in spawn)) {
      throw new Error(`Provider launch did not succeed: ${JSON.stringify(spawn)}`)
    }
    const { relayId, pid } = spawn
    const event = (seq: number, line: string) => ({
      type: 'event',
      event: 'relayData',
      sessionId: relayId,
      payload: { seq, line }
    })
    const firstEvents: unknown[] = []
    first.onEvent((frame) => firstEvents.push(frame))
    await first.request('relayAttach', { relayId, fromSeq: 0 })
    await vi.waitFor(() => expect(firstEvents).toContainEqual(event(1, 'ready')))
    await first.request('relayAck', { relayId, seq: 1 })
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
    await expect(
      second.request('shutdown', { killSessions: true, preserveLiveRelays: true })
    ).resolves.toEqual({ relaysKept: true })

    const secondEvents: unknown[] = []
    second.onEvent((frame) => secondEvents.push(frame))
    await second.request('relayAttach', { relayId, fromSeq: 1 })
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
