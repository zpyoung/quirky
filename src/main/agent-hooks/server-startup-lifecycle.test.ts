import { afterEach, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentHookServer } from './server'
import type { drainAgentHookSpoolAsync } from '../../shared/agent-hook-spool'
import type * as HookSpoolModule from '../../shared/agent-hook-spool'
import { getEndpointFileName } from '../../shared/agent-hook-listener/endpoint-publication'

const drain = vi.hoisted(() => vi.fn<typeof drainAgentHookSpoolAsync>())
vi.mock('../../shared/agent-hook-spool', async (importOriginal) => ({
  ...(await importOriginal<typeof HookSpoolModule>()),
  drainAgentHookSpoolAsync: drain
}))

const directories: string[] = []
const servers: { stop: () => void }[] = []
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.stop()
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
  drain.mockReset()
})

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'hook-startup-'))
  directories.push(directory)
  const server = new AgentHookServer()
  servers.push(server)
  return {
    start: () => server.start({ env: 'production', userDataPath: directory }),
    stop: () => server.stop(),
    port: () => Number(server.buildPtyEnv().QUIRKY_AGENT_HOOK_PORT ?? 0),
    endpoint: join(directory, 'agent-hooks', getEndpointFileName())
  }
}

function pauseReplay() {
  let release: (() => void) | undefined
  drain.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(0)
      })
  )
  return () => release?.()
}

it('shares one main startup while replay is pending', async () => {
  const server = fixture()
  const release = pauseReplay()
  const first = server.start()
  const second = server.start()
  expect(second).toBe(first)
  expect(drain).toHaveBeenCalledTimes(1)
  expect(server.port()).toBe(0)
  release()
  await Promise.all([first, second])
  expect(server.port()).toBeGreaterThan(0)
  expect(existsSync(server.endpoint)).toBe(true)
  expect((await fetch(`http://127.0.0.1:${server.port()}`)).status).toBe(404)
})

it('does not bind a main listener after stop interrupts replay', async () => {
  const server = fixture()
  const release = pauseReplay()
  const starting = server.start()
  server.stop()
  release()
  await starting
  expect(server.port()).toBe(0)
  expect(existsSync(server.endpoint)).toBe(false)
})

it('restarts main after an interrupted startup settles', async () => {
  const server = fixture()
  const release = pauseReplay()
  const first = server.start()
  server.stop()
  drain.mockResolvedValue(0)
  const restarted = server.start()
  expect(drain).toHaveBeenCalledTimes(1)
  release()
  await Promise.all([first, restarted])
  expect(drain).toHaveBeenCalledTimes(2)
  expect(server.port()).toBeGreaterThan(0)
  expect(existsSync(server.endpoint)).toBe(true)
})

it('allows a fresh main startup after replay admission rejects', async () => {
  const server = fixture()
  drain.mockRejectedValueOnce(new Error('admission unavailable'))
  await expect(server.start()).rejects.toThrow('admission unavailable')
  expect(server.port()).toBe(0)
  drain.mockResolvedValue(0)
  await server.start()
  expect(server.port()).toBeGreaterThan(0)
  expect(existsSync(server.endpoint)).toBe(true)
})

it('cancels a queued main restart when stopped again before replay settles', async () => {
  const server = fixture()
  const release = pauseReplay()
  const first = server.start()
  server.stop()
  const restarted = server.start()
  server.stop()
  release()
  await Promise.all([first, restarted])
  expect(drain).toHaveBeenCalledTimes(1)
  expect(server.port()).toBe(0)
  expect(existsSync(server.endpoint)).toBe(false)
})
