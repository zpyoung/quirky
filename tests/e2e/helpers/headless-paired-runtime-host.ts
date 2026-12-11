import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { RmOptions } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, type ElectronApplication } from '@stablyai/playwright-test'
import { RuntimeClient } from '../../../src/cli/runtime/client'
import type { GlobalSettings } from '../../../src/shared/global-settings-types'
import { getE2ECompletedOnboardingProfile } from './e2e-completed-onboarding-profile'
import { getQuirkyElectronLaunchArgs } from './electron-launch-args'
import { cleanupE2EDaemons, closeElectronAppForE2E } from './electron-process-shutdown'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from './electron-home-isolation'
import type { RuntimeDesktopPairingOffer } from './paired-electron-client'
import { readPairingOffer, readServeReadiness } from './headless-paired-runtime-serve-readiness'
import { retryTransientMainEvaluate } from './electron-main-evaluate-retry'
import type {
  ElectronDebugLaunchOptions,
  ElectronMainTestDriver
} from './electron-without-focus-emulation'

export type HeadlessPairedRuntimeHost<App extends ElectronMainTestDriver = ElectronApplication> = {
  /** Current serve process. Replaced by `restartServeProcess`, so always read it fresh. */
  readonly app: App
  client: RuntimeClient
  dispose: () => Promise<void>
  offer: RuntimeDesktopPairingOffer
  /**
   * Quits the serve process and starts a new one on the same user-data directory,
   * pairing keys, and WebSocket port, so an already-paired client reconnects to the
   * same environment record without a fresh offer. Requires `pinnedServePort: true`.
   */
  restartServeProcess: (options?: {
    /**
     * Runs with no serve process alive, before the replacement launches. The only safe window to
     * edit the profile: the quitting process flushes its own state on the way out, and the
     * replacement reads the file at startup.
     */
    betweenProcesses?: () => void | Promise<void>
  }) => Promise<void>
  userDataDir: string
  /** The isolated launch environment, for another host started on the same profile. */
  env: NodeJS.ProcessEnv
  /** Electron's own argv for this serve host, without the serve flags. */
  electronArgs: string[]
}

type HeadlessHostCleanup = () => Promise<void> | void

// Why: Windows keeps a just-killed daemon's handles on the profile briefly, so removal sees EPERM.
const PROFILE_REMOVAL: RmOptions = { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }

/** CI diagnostics: the profile's logs outlive its deletion when this names a directory. */
function preserveProfileLogs(userDataDir: string): void {
  const target = process.env.QUIRKY_E2E_PRESERVE_PROFILE_LOGS_DIR
  const logs = path.join(userDataDir, 'logs')
  if (target && existsSync(logs)) {
    cpSync(logs, path.join(target, path.basename(userDataDir)), { recursive: true })
  }
}

async function cleanupHeadlessHostResources(cleanups: HeadlessHostCleanup[]): Promise<void> {
  const failures: unknown[] = []
  for (const cleanup of cleanups) {
    try {
      await cleanup()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Failed to clean up headless paired runtime host')
  }
}

/**
 * Loopback port that is free right now, so a serve process can be relaunched onto the
 * same endpoint an already-paired client recorded. `--serve-port 0` cannot: the kernel
 * hands the second process a different port and the paired client keeps dialing the old one.
 */
async function reserveFreeLoopbackPort(): Promise<number> {
  const probe = createServer()
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject)
      probe.listen(0, '127.0.0.1', () => {
        probe.off('error', reject)
        resolve()
      })
    })
    return (probe.address() as AddressInfo).port
  } finally {
    await new Promise<void>((resolve) => probe.close(() => resolve()))
  }
}

type HeadlessPairedRuntimeOptions = {
  agentBrowserSocketParent?: string
  executablePath?: string
  initialSettings?: Partial<GlobalSettings>
  loopbackOnly?: boolean
  /** `mobile` makes its only offer a phone pairing; a desktop plus a direct phone is unsupported. */
  pairingScope?: 'runtime' | 'mobile'
  /** Bind a stable loopback port so `restartServeProcess` can reclaim it. */
  pinnedServePort?: boolean
  userDataParent?: string
}

type HeadlessMainLaunch = (options: ElectronDebugLaunchOptions) => Promise<ElectronMainTestDriver>

export function launchHeadlessPairedRuntimeHost(
  options?: HeadlessPairedRuntimeOptions
): Promise<HeadlessPairedRuntimeHost>
export function launchHeadlessPairedRuntimeHost(
  options: HeadlessPairedRuntimeOptions & { launch: HeadlessMainLaunch }
): Promise<HeadlessPairedRuntimeHost<ElectronMainTestDriver>>
export async function launchHeadlessPairedRuntimeHost(
  options: HeadlessPairedRuntimeOptions & { launch?: HeadlessMainLaunch } = {}
): Promise<HeadlessPairedRuntimeHost<ElectronMainTestDriver>> {
  const userDataDir = mkdtempSync(
    path.join(options.userDataParent ?? os.tmpdir(), 'quirky-e2e-headless-paired-')
  )
  const servePort = options.pinnedServePort === true ? await reserveFreeLoopbackPort() : 0
  let agentBrowserSocketDir: string | null = null
  let app: ElectronMainTestDriver | undefined
  const cleanupAgentBrowserSocket = (): void => {
    if (agentBrowserSocketDir) {
      rmSync(agentBrowserSocketDir, { recursive: true, force: true })
    }
  }
  try {
    agentBrowserSocketDir = options.agentBrowserSocketParent
      ? mkdtempSync(path.join(options.agentBrowserSocketParent, 'quirky-ab-'))
      : null
    const profile = getE2ECompletedOnboardingProfile()
    writeFileSync(
      path.join(userDataDir, 'quirky-data.json'),
      `${JSON.stringify({ ...profile, settings: { ...profile.settings, ...options.initialSettings } }, null, 2)}\n`
    )
    const { ELECTRON_RUN_AS_NODE: _unused, ...cleanEnv } = process.env
    void _unused
    const isolation = createElectronHomeIsolation({
      inheritedEnv: cleanEnv,
      launchEnv: {
        NODE_ENV: 'development',
        QUIRKY_E2E_ENFORCE_SINGLE_INSTANCE_LOCK: '1',
        QUIRKY_E2E_HEADLESS: '1'
      },
      extraEnv: {},
      userDataDir
    })
    if (agentBrowserSocketDir) {
      isolation.env.AGENT_BROWSER_SOCKET_DIR = agentBrowserSocketDir
    }
    const env = { ...isolation.env, NODE_ENV: 'development' as const }
    const mainPath = path.join(process.cwd(), 'out', 'main', 'index.js')
    const launchServeProcess = (): Promise<ElectronMainTestDriver> => {
      const launchOptions = {
        ...(options.executablePath ? { executablePath: options.executablePath } : {}),
        args: [
          ...(options.executablePath ? [] : getQuirkyElectronLaunchArgs(mainPath, false)),
          '--serve',
          '--serve-json',
          '--serve-port',
          String(servePort),
          '--serve-pairing-address',
          '127.0.0.1',
          ...(options.loopbackOnly ? ['--serve-bind', '127.0.0.1'] : []),
          ...(options.pairingScope === 'mobile' ? ['--serve-mobile-pairing'] : [])
        ],
        env
      }
      return options.launch ? options.launch(launchOptions) : electron.launch(launchOptions)
    }
    const started = await launchServeProcess()
    app = started
    // The inspector is available before Electron has installed its main-process module.
    const offer = await readPairingOffer(started)
    const home = await retryTransientMainEvaluate(() =>
      started.evaluate(({ app: electronApp }) => electronApp.getPath('home'))
    )
    assertElectronResolvedIsolatedHome(home, isolation)
    let serveProcess = started
    // Why: a failed relaunch leaves only the already-closed app, which dispose must not close again
    // (that throw would replace the launch error).
    let serveProcessOpen = true
    return {
      get app() {
        return serveProcess
      },
      client: new RuntimeClient(userDataDir, 5_000),
      offer,
      userDataDir,
      env,
      electronArgs: options.executablePath ? [] : getQuirkyElectronLaunchArgs(mainPath, false),
      restartServeProcess: async (restartOptions = {}) => {
        if (options.pinnedServePort !== true) {
          throw new Error(
            'restartServeProcess requires launchHeadlessPairedRuntimeHost({ pinnedServePort: true })'
          )
        }
        await closeElectronAppForE2E(serveProcess)
        serveProcessOpen = false
        await restartOptions.betweenProcesses?.()
        const relaunched = await launchServeProcess()
        serveProcess = relaunched
        serveProcessOpen = true
        await readServeReadiness(relaunched, { requirePairingOffer: false })
      },
      dispose: async () => {
        await cleanupHeadlessHostResources([
          ...(serveProcessOpen
            ? [
                () =>
                  closeElectronAppForE2E(serveProcess, {
                    cleanupDaemonsForUserDataDir: userDataDir
                  })
              ]
            : []),
          () => cleanupE2EDaemons(userDataDir),
          () => preserveProfileLogs(userDataDir),
          () => rmSync(userDataDir, PROFILE_REMOVAL),
          cleanupAgentBrowserSocket
        ])
      }
    }
  } catch (error) {
    const failedApp = app
    try {
      await cleanupHeadlessHostResources([
        ...(failedApp
          ? [() => closeElectronAppForE2E(failedApp, { cleanupDaemonsForUserDataDir: userDataDir })]
          : []),
        () => cleanupE2EDaemons(userDataDir),
        () => preserveProfileLogs(userDataDir),
        () => rmSync(userDataDir, PROFILE_REMOVAL),
        cleanupAgentBrowserSocket
      ])
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Headless runtime startup and cleanup failed')
    }
    throw error
  }
}
