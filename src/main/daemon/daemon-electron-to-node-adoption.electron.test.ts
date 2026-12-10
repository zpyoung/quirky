/**
 * A daemon the previous build started under Electron (`ELECTRON_RUN_AS_NODE`) must survive a
 * launcher whose daemons run on plain Node: a busy one is adopted with its terminals intact, and
 * only once it has retired on its own does a Node daemon take the endpoint. Linux only, where the
 * AppImage moves its daemon from Electron to the bundled Node.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  buildDaemonLauncherDriver,
  closeLauncherWindows,
  daemonTestEnv,
  executableOf,
  installDaemonEntry,
  isProcessAlive,
  openLauncherWindow,
  profileDaemonPid,
  type LauncherWindow
} from './daemon-launcher-driver-fixture'
import {
  buildDaemonSessionClient,
  runDaemonSessionClient,
  type DaemonSessionClientResult
} from '../quirkyd/quirkyd-daemon-session-client-fixture'
import {
  killAndAwaitExit,
  killProfileDaemons,
  removeTestRoot
} from '../quirkyd/quirkyd-daemon-teardown-fixture'
import { locatePinnedNodeForTests } from '../quirkyd/quirkyd-node-slot-fixture'

type Runtime = 'electron' | 'node'

const requireFromTest = createRequire(import.meta.url)
const linux = process.platform === 'linux'
let root = ''
let launcher = ''
let client = ''
let appPath = ''
const runtimes: Record<Runtime, string> = { electron: '', node: '' }
const shells = new Set<number>()
const profiles = new Set<string>()

function openWindow(
  runtime: Runtime,
  userData: string,
  appVersion: string
): Promise<LauncherWindow> {
  return openLauncherWindow(
    runtimes[runtime],
    [launcher, userData, appPath, appVersion],
    daemonTestEnv(runtime === 'electron' ? { ELECTRON_RUN_AS_NODE: '1' } : {})
  )
}

async function session(
  op: 'create' | 'attach',
  userData: string,
  ownerPid: number,
  sessionId: string,
  marker: string
): Promise<DaemonSessionClientResult> {
  const parsed = await runDaemonSessionClient({
    executable: runtimes.node,
    client,
    op,
    userData,
    ownerPid,
    sessionId,
    marker,
    cwd: root,
    env: daemonTestEnv()
  })
  shells.add(parsed.pid)
  return parsed
}

function newProfile(name: string): string {
  const userData = join(root, name)
  mkdirSync(userData, { recursive: true, mode: 0o700 })
  profiles.add(userData)
  return userData
}

describe.runIf(linux)('an Electron-hosted daemon meeting a Node-hosted launcher', () => {
  beforeAll(async () => {
    const electron: unknown = requireFromTest('electron')
    if (typeof electron !== 'string') {
      throw new Error('The Electron executable is unavailable')
    }
    runtimes.electron = realpathSync(electron)
    runtimes.node = realpathSync(locatePinnedNodeForTests() ?? process.execPath)
    // Short root: the daemon's socket must fit sun_path.
    root = realpathSync(mkdtempSync('/tmp/quirky-e2n-'))
    appPath = join(root, 'app')
    launcher = join(root, 'launcher.cjs')
    client = join(root, 'client.cjs')
    await Promise.all([
      installDaemonEntry(join(appPath, 'out'), join(appPath, 'node_modules')),
      buildDaemonLauncherDriver(launcher),
      buildDaemonSessionClient(client)
    ])
  }, 120_000)

  afterEach(async () => {
    await closeLauncherWindows()
    await killAndAwaitExit(shells)
    shells.clear()
    for (const userData of profiles) {
      await killProfileDaemons(userData)
    }
    profiles.clear()
  })

  afterAll(async () => {
    if (root) {
      await removeTestRoot(root)
    }
  })

  it.for([
    ['the same build', '1.0.0'],
    ['an upgraded build', '1.1.0']
  ] as const)(
    'keeps a busy Electron daemon and its terminal when %s relaunches on Node',
    { timeout: 120_000 },
    async ([, nextVersion]) => {
      const userData = newProfile(`busy-${nextVersion}`)
      const previous = await openWindow('electron', userData, '1.0.0')
      expect(previous.result).toEqual({ adopted: false, mode: null })
      const pid = profileDaemonPid(userData)
      assert(pid !== null)
      expect(executableOf(pid)).toBe(runtimes.electron)

      const created = await session('create', userData, pid, 'e2n-live', 'BEFORE')
      expect(created).toMatchObject({ isReattach: false, output: true })
      await previous.quit()
      expect(isProcessAlive(pid)).toBe(true)

      const next = await openWindow('node', userData, nextVersion)
      // Adopted as a normal target, never replaced or quarantined, while it owns a live shell.
      expect(next.result).toEqual({ adopted: true, mode: null })
      expect(profileDaemonPid(userData)).toBe(pid)
      expect(isProcessAlive(created.pid)).toBe(true)
      const attached = await session('attach', userData, pid, 'e2n-live', 'AFTER')
      expect(attached).toEqual({ pid: created.pid, isReattach: true, output: true })
      await next.quit()
      expect(isProcessAlive(pid)).toBe(true)
    }
  )

  it(
    'starts the next daemon on Node once the Electron daemon has retired',
    { timeout: 120_000 },
    async () => {
      const userData = newProfile('retired')
      const previous = await openWindow('electron', userData, '1.0.0')
      const oldPid = profileDaemonPid(userData)
      expect(oldPid).not.toBeNull()
      await previous.quit()
      // An idle daemon leaves with its last client, as when the old window quits with no terminals.
      await vi.waitFor(() => expect(isProcessAlive(oldPid!)).toBe(false), { timeout: 30_000 })

      const next = await openWindow('node', userData, '1.1.0')
      expect(next.result).toEqual({ adopted: false, mode: null })
      const newPid = profileDaemonPid(userData)
      assert(newPid !== null)
      expect(newPid).not.toBe(oldPid)
      expect(executableOf(newPid)).toBe(runtimes.node)
      expect(await session('create', userData, newPid, 'e2n-fresh', 'FRESH')).toMatchObject({
        isReattach: false,
        output: true
      })
      await next.quit()
    }
  )
})
