import './mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selectDaemonEndpoint } from './daemon-endpoint-generation'
import { createLegacyDaemonAdapters } from './daemon-legacy-adapters'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { DaemonPtyRouter } from './daemon-pty-router'
import { DaemonServer } from './daemon-server'
import {
  PROTOCOL_VERSION,
  STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION
} from './daemon-protocol-version'
import { getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import type { DaemonFileLog } from './daemon-file-log'
import type { SubprocessHandle } from './session-subprocess-handle'

type FixtureSubprocess = SubprocessHandle & { emitData: (data: string) => void }

function createFixtureSubprocess(pid: number): FixtureSubprocess {
  let onData: ((data: string) => void) | undefined
  let onExit: ((code: number) => void) | undefined
  return {
    pid,
    getForegroundProcess: vi.fn(() => null),
    write: vi.fn(),
    resize: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    kill: vi.fn(() => onExit?.(0)),
    forceKill: vi.fn(() => onExit?.(137)),
    signal: vi.fn(),
    onData: vi.fn((callback) => {
      onData = callback
    }),
    onExit: vi.fn((callback) => {
      onExit = callback
    }),
    dispose: vi.fn(),
    emitData: (data) => onData?.(data)
  }
}

describe('daemon PTY upgrade adoption', () => {
  const servers: DaemonServer[] = []
  const adapters: DaemonPtyAdapter[] = []
  const directories: string[] = []
  let router: DaemonPtyRouter | null = null

  afterEach(async () => {
    router?.dispose()
    router = null
    for (const adapter of adapters.splice(0)) {
      adapter.dispose()
    }
    await Promise.all(servers.splice(0).map((server) => server.shutdown()))
    for (const directory of directories.splice(0)) {
      selectDaemonEndpoint(directory, null)
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it.each([
    { currentProtocol: STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION, sameWire: false },
    { currentProtocol: PROTOCOL_VERSION, sameWire: false },
    { currentProtocol: PROTOCOL_VERSION, sameWire: true }
  ])(
    'adopts the original PTY at v$currentProtocol (unchanged protocol: $sameWire)',
    async ({ currentProtocol, sameWire }) => {
      const directory = mkdtempSync(join(tmpdir(), 'daemon-pty-upgrade-adoption-'))
      directories.push(directory)
      const legacyProtocol = sameWire ? currentProtocol : currentProtocol - 1
      if (sameWire) {
        selectDaemonEndpoint(directory, '2026.1209.0')
      }
      const legacySocketPath = getDaemonSocketPath(directory, sameWire ? undefined : legacyProtocol)
      const legacyTokenPath = getDaemonTokenPath(directory, sameWire ? undefined : legacyProtocol)
      if (sameWire) {
        selectDaemonEndpoint(directory, '2026.1210.0')
      }
      const currentSocketPath = getDaemonSocketPath(
        directory,
        sameWire ? undefined : currentProtocol
      )
      const currentTokenPath = getDaemonTokenPath(directory, sameWire ? undefined : currentProtocol)
      const log: DaemonFileLog = { log: () => {}, close: () => {} }
      const legacySubprocesses: FixtureSubprocess[] = []
      const currentSubprocesses: FixtureSubprocess[] = []
      const legacyServer = new DaemonServer({
        socketPath: legacySocketPath,
        tokenPath: legacyTokenPath,
        protocolVersion: legacyProtocol,
        log,
        spawnSubprocess: () => {
          const subprocess = createFixtureSubprocess(30_030)
          legacySubprocesses.push(subprocess)
          return subprocess
        }
      })
      const currentServer = new DaemonServer({
        socketPath: currentSocketPath,
        tokenPath: currentTokenPath,
        protocolVersion: currentProtocol,
        log,
        spawnSubprocess: () => {
          const subprocess = createFixtureSubprocess(31_031)
          currentSubprocesses.push(subprocess)
          return subprocess
        }
      })
      servers.push(legacyServer, currentServer)
      await Promise.all([legacyServer.start(), currentServer.start()])

      const oldAppAdapter = new DaemonPtyAdapter({
        socketPath: legacySocketPath,
        tokenPath: legacyTokenPath,
        protocolVersion: legacyProtocol
      })
      adapters.push(oldAppAdapter)
      const original = await oldAppAdapter.spawn({
        sessionId: 'existing-pane',
        cols: 80,
        rows: 24
      })
      legacySubprocesses[0]?.emitData('output-before-upgrade')
      await vi.waitFor(async () =>
        expect(
          (
            await oldAppAdapter.spawn({
              sessionId: original.id,
              cols: 80,
              rows: 24,
              attachOnly: true
            })
          ).snapshot
        ).toContain('output-before-upgrade')
      )
      oldAppAdapter.dispose()

      legacySubprocesses[0]?.emitData('output-while-disconnected')
      const legacy =
        currentProtocol === PROTOCOL_VERSION
          ? await createLegacyDaemonAdapters(directory, join(directory, 'history'))
          : [
              new DaemonPtyAdapter({
                socketPath: legacySocketPath,
                tokenPath: legacyTokenPath,
                protocolVersion: legacyProtocol
              })
            ]
      const currentAdapter = new DaemonPtyAdapter({
        socketPath: currentSocketPath,
        tokenPath: currentTokenPath,
        protocolVersion: currentProtocol
      })
      adapters.push(...legacy, currentAdapter)
      router = new DaemonPtyRouter({ current: currentAdapter, legacy })
      await router.discoverLegacySessions()

      const adopted = await router.spawn({
        sessionId: original.id,
        cols: 120,
        rows: 40,
        attachOnly: true,
        command: 'must-not-run'
      })

      expect(adopted).toMatchObject({
        id: original.id,
        incarnationId: original.incarnationId,
        isReattach: true,
        snapshot: expect.stringContaining('output-while-disconnected')
      })
      expect(legacySubprocesses).toHaveLength(1)
      expect(currentSubprocesses).toHaveLength(0)
      expect(adopted.snapshot).toContain('output-before-upgrade')
      router.write(original.id, 'input-after-upgrade')
      await vi.waitFor(() =>
        expect(legacySubprocesses[0]?.write).toHaveBeenCalledWith('input-after-upgrade')
      )
      const fresh = await router.spawn({ sessionId: 'new-pane', cols: 80, rows: 24 })
      expect(fresh).toMatchObject({ id: 'new-pane' })
      expect(currentSubprocesses.map((subprocess) => subprocess.pid)).toEqual([31_031])
      expect(legacySubprocesses).toHaveLength(1)
      if (sameWire) {
        await router.disconnectOnly()
        selectDaemonEndpoint(directory, '2026.1209.0')
        const downgraded = new DaemonPtyAdapter({
          socketPath: getDaemonSocketPath(directory),
          tokenPath: getDaemonTokenPath(directory),
          protocolVersion: currentProtocol
        })
        const surviving = await createLegacyDaemonAdapters(directory, join(directory, 'history'))
        adapters.push(downgraded, ...surviving)
        router = new DaemonPtyRouter({ current: downgraded, legacy: surviving })
        await router.discoverLegacySessions()
        currentSubprocesses[0]?.emitData('output-across-downgrade')
        await expect(
          router.spawn({
            sessionId: fresh.id,
            attachOnly: true,
            cols: 80,
            rows: 24
          })
        ).resolves.toMatchObject({
          incarnationId: fresh.incarnationId,
          isReattach: true,
          snapshot: expect.stringContaining('output-across-downgrade')
        })
      }
    }
  )
})
