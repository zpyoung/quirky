import './mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TERMINAL_HOST_CAP_HINT } from '../../shared/terminal-spawn-error-copy'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { createMockSubprocess } from './daemon-pty-adapter-test-harness'
import { DaemonServer } from './daemon-server'
import { getDaemonSocketPath } from './daemon-spawner'
import { HostTerminalPolicy } from './host-terminal-policy'

let directory: string
let server: DaemonServer | undefined
let adapter: DaemonPtyAdapter | undefined

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'quirky-limit-rpc-'))
})

afterEach(async () => {
  adapter?.dispose()
  await server?.shutdown()
  rmSync(directory, { recursive: true, force: true })
  adapter = undefined
  server = undefined
})

async function start(policy?: HostTerminalPolicy) {
  const endpoint = {
    socketPath: getDaemonSocketPath(directory),
    tokenPath: join(directory, 'token')
  }
  const fork = vi.fn(() => createMockSubprocess())
  server = new DaemonServer({
    ...endpoint,
    spawnSubprocess: fork,
    ...(policy ? { terminalLimitPolicy: policy } : {})
  })
  await server.start()
  adapter = new DaemonPtyAdapter(endpoint)
  return { adapter, fork }
}

it('does not replace or break an older daemon that does not answer the optional RPC', async () => {
  const { adapter } = await start()
  await expect(adapter.terminalLimit()).resolves.toBeNull()
  await expect(
    adapter.spawn({ cols: 80, rows: 24, cwd: directory, sessionId: 'still-works' })
  ).resolves.toMatchObject({
    id: 'still-works'
  })
})

it('applies a confirmed save to the next fork, but an existing terminal still attaches', async () => {
  const policy = new HostTerminalPolicy(
    join(directory, 'host', 'terminals.json'),
    {},
    async () => 127
  )
  const { adapter, fork } = await start(policy)
  const status = await adapter.terminalLimit()
  if (!status) {
    throw new Error('expected policy support')
  }
  expect(status).toMatchObject({ maxTerminals: 64, systemPtyLimit: 127, editable: true })
  const spawn = (sessionId: string) =>
    adapter.spawn({ cols: 80, rows: 24, cwd: directory, sessionId })
  await spawn('first')
  await spawn('second')
  await expect(
    adapter.terminalLimit({ maxTerminals: 1, daemonNonce: 'old-daemon' })
  ).rejects.toThrow('Terminal host changed')
  await expect(
    adapter.terminalLimit({ maxTerminals: 1, daemonNonce: status.daemonNonce })
  ).resolves.toMatchObject({
    maxTerminals: 1,
    source: 'saved'
  })
  await expect(spawn('third')).rejects.toThrow(TERMINAL_HOST_CAP_HINT)
  await expect(spawn('second')).resolves.toMatchObject({ id: 'second', isReattach: true })
  expect(fork).toHaveBeenCalledTimes(2)
})

it('reports the terminals the host cap counts, so the app can warn before a start is refused', async () => {
  const policy = new HostTerminalPolicy(
    join(directory, 'host', 'terminals.json'),
    {},
    async () => 127
  )
  const { adapter } = await start(policy)
  await expect(adapter.terminalLimit()).resolves.toMatchObject({ terminalsInUse: 0 })
  await adapter.spawn({ cols: 80, rows: 24, cwd: directory, sessionId: 'first' })
  await adapter.spawn({ cols: 80, rows: 24, cwd: directory, sessionId: 'second' })
  await expect(adapter.terminalLimit()).resolves.toMatchObject({ terminalsInUse: 2 })
})
