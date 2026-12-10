import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRelaySpawnSpec } from '../../daemon-provider-relay-protocol'
import { ProviderRelayHost } from '../provider-relay-host'

let runtimeDir: string
let host: ProviderRelayHost
const connected = () => true
let spec: ProviderRelaySpawnSpec

beforeEach(async () => {
  runtimeDir = await mkdtemp(join(tmpdir(), 'q-relay-host-'))
  spec = { command: process.execPath, args: ['-e', 'process.exit(0)'], cwd: runtimeDir, env: {} }
  host = new ProviderRelayHost({
    runtimeDir,
    appVersion: null,
    entryPath: null,
    daemonInstance: 'test-daemon',
    acceptsWork: connected,
    onLiveCountChanged: () => {},
    log: () => {}
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await host.dispose()
  await rm(runtimeDir, { recursive: true, force: true })
})

it('caps in-flight launches and retains failures without evicting receipts inside the retry window', async () => {
  const directory = join(runtimeDir, 'chat-relay')
  await mkdir(directory)
  await chmod(directory, 0o755)
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  const unavailable = { refused: 'unavailable' }
  const launchBatch = (offset: number) =>
    Promise.all(
      Array.from({ length: 64 }, (_, i) =>
        expect(host.spawn(spec, `chat-${offset + i}`, connected)).rejects.toThrow(
          'Relay directory is not private'
        )
      )
    )
  const pending = launchBatch(0)
  expect(host.list().pendingChatKeys).toHaveLength(64)
  const joined = expect(host.spawn(undefined, 'chat-0', connected, true)).rejects.toThrow(
    'Relay directory is not private'
  )
  await Promise.all([
    expect(host.spawn(spec, 'overflow', connected)).resolves.toEqual(unavailable),
    pending,
    joined
  ])
  expect(host.liveCount).toBe(0)

  for (const offset of [64, 128, 192]) {
    await launchBatch(offset)
  }
  clock.mockReturnValue(60_000)
  await expect(host.spawn(spec, 'overflow', connected)).resolves.toEqual(unavailable)
  const staleSpec = { ...spec, appVersion: 'not-the-admitted-bundle' }
  await expect(host.spawn(staleSpec, 'chat-0', connected)).rejects.toThrow(
    'Relay directory is not private'
  )
  clock.mockReturnValue(90_001)
  const unknown = {
    spawnError: {
      code: 'RELAY_LAUNCH_UNKNOWN',
      message: 'Original relay launch is no longer known'
    }
  }
  await expect(host.spawn(undefined, 'chat-0', connected, true)).resolves.toEqual(unknown)
  await expect(host.spawn(undefined, 'never-admitted', connected, true)).resolves.toEqual(unknown)
  expect(host.list()).toEqual({ relays: [], pendingChatKeys: [] })
  await expect(host.spawn(staleSpec, 'chat-0', connected)).resolves.toEqual({
    refused: 'stale-bundle'
  })
  await expect(host.spawn(spec, 'overflow', connected)).rejects.toThrow(
    'Relay directory is not private'
  )
})

it('does not let a replacement connection take over the admitted launch', async () => {
  let originalConnected = true
  const original = host.spawn(spec, 'fenced-chat', () => originalConnected)
  originalConnected = false
  const replacement = host.spawn(spec, 'fenced-chat', connected)
  const refused = { refused: 'unavailable' }
  await expect(Promise.all([original, replacement])).resolves.toEqual([refused, refused])
  await expect(host.spawn(spec, 'fenced-chat', connected)).resolves.toEqual(refused)
  expect(host.list()).toEqual({ relays: [], pendingChatKeys: [] })
})

it('does not create the spool directory or sweep through a directory symlink', async () => {
  await host.sweepDeadOwnerSpools()
  await expect(readdir(runtimeDir)).resolves.toEqual([])
  const target = join(runtimeDir, 'target')
  await mkdir(target, { mode: 0o700 })
  const file = 'r-2147483647-00000000-0000-4000-8000-000000000000.ndjson'
  await writeFile(join(target, file), '')
  await symlink(target, join(runtimeDir, 'chat-relay'))
  const kill = process.kill.bind(process)
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === 0x7fffffff) {
      throw Object.assign(new Error('PID probe failed'), { code: 'ESRCH' })
    }
    return kill(pid, signal)
  })
  await host.sweepDeadOwnerSpools()
  await expect(readdir(target)).resolves.toEqual([file])
})
