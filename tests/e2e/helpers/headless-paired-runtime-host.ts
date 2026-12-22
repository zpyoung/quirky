import { randomInt } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { RmOptions } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, type ElectronApplication } from '@stablyai/playwright-test'
import { RuntimeClient } from '../../../src/cli/runtime/client'
import type { GlobalSettings } from '../../../src/shared/global-settings-types'
import { getE2ECompletedOnboardingProfile } from './e2e-completed-onboarding-profile'
import {
  getElectronIsolatedKeychainArgs,
  getQuirkyElectronLaunchArgs
} from './electron-launch-args'
import { cleanupE2EDaemons, closeElectronAppForE2E } from './electron-process-shutdown'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from './electron-home-isolation'
import type { RuntimeDesktopPairingOffer } from './paired-electron-client'
import { readPairingOffer, readServeReadiness } from './headless-paired-runtime-serve-readiness'
import { retryTransientMainEvaluate } from './electron-main-evaluate-retry'

export type HeadlessPairedRuntimeHost = {
  /** Current serve process. Replaced by `restartServeProcess`, so always read it fresh. */
  readonly app: ElectronApplication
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

async function canListenOnEveryAddress(port: number): Promise<boolean> {
  const probe = createServer()
  try {
    return await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false))
      probe.listen(port, '0.0.0.0', () => resolve(true))
    })
  } finally {
    await new Promise<void>((resolve) => probe.close(() => resolve()))
  }
}

/**
 * A port a serve process can start on and be relaunched onto, so a paired client keeps the
 * endpoint it recorded. `--serve-port 0` cannot: the second process gets a different port.
 */
async function pickStableServePort(): Promise<number> {
  // below every ephemeral range, so no outgoing connection takes it before serve binds
  const first = 20_000
  const count = 12_000
  const offset = randomInt(count)
  for (let step = 0; step < count; step += 1) {
    const port = first + ((offset + step) % count)
    if (await canListenOnEveryAddress(port)) {
      return port
    }
  }
  throw new Error(`no free port from ${first} to ${first + count - 1}`)
}

export async function launchHeadlessPairedRuntimeHost(
  options: {
    agentBrowserSocketParent?: string
    executablePath?: string
    initialSettings?: Partial<GlobalSettings>
    extraEnv?: Record<string, string>
    prepareProfile?: (directory: string) => Promise<void>
    /**
     * `mobile` makes `offer` a phone pairing (`quirky serve --mobile-pairing`). It is the host's only
     * offer, so no desktop can pair to such a host: a desktop plus a direct phone is unsupported.
     */
    pairingScope?: 'runtime' | 'mobile'
    /** Bind a stable port so `restartServeProcess` can reclaim it. */
    pinnedServePort?: boolean
    userDataParent?: string
  } = {}
): Promise<HeadlessPairedRuntimeHost> {
  const userDataDir = mkdtempSync(
    path.join(options.userDataParent ?? os.tmpdir(), 'quirky-e2e-headless-paired-')
  )
  const servePort = options.pinnedServePort === true ? await pickStableServePort() : 0
  let agentBrowserSocketDir: string | null = null
  let app: ElectronApplication | undefined
  try {
    agentBrowserSocketDir = options.agentBrowserSocketParent
      ? mkdtempSync(path.join(options.agentBrowserSocketParent, 'quirky-ab-'))
      : null
    const profile = getE2ECompletedOnboardingProfile()
    writeFileSync(
      path.join(userDataDir, 'quirky-data.json'),
      `${JSON.stringify({ ...profile, settings: { ...profile.settings, ...options.initialSettings } }, null, 2)}\n`
    )
    await options.prepareProfile?.(userDataDir)
    const { ELECTRON_RUN_AS_NODE: _unused, ...cleanEnv } = process.env
    void _unused
    const isolation = createElectronHomeIsolation({
      inheritedEnv: cleanEnv,
      launchEnv: {
        NODE_ENV: 'development',
        QUIRKY_E2E_ENFORCE_SINGLE_INSTANCE_LOCK: '1',
        QUIRKY_E2E_HEADLESS: '1'
      },
      extraEnv: options.extraEnv ?? {},
      userDataDir
    })
    if (agentBrowserSocketDir) {
      isolation.env.AGENT_BROWSER_SOCKET_DIR = agentBrowserSocketDir
    }
    const mainPath = path.join(process.cwd(), 'out', 'main', 'index.js')
    const launchServeProcess = (): Promise<ElectronApplication> =>
      electron.launch({
        ...(options.executablePath ? { executablePath: options.executablePath } : {}),
        args: [
          ...(options.executablePath
            ? getElectronIsolatedKeychainArgs()
            : getQuirkyElectronLaunchArgs(mainPath, false)),
          '--serve',
          '--serve-json',
          '--serve-port',
          String(servePort),
          '--serve-pairing-address',
          '127.0.0.1',
          ...(options.pairingScope === 'mobile' ? ['--serve-mobile-pairing'] : [])
        ],
        env: isolation.env
      })
    const launched = await launchServeProcess()
    app = launched
    const [offer] = await Promise.all([
      readPairingOffer(app),
      retryTransientMainEvaluate(() =>
        launched.evaluate(({ app: electronApp }) => electronApp.getPath('home'))
      ).then((home) => assertElectronResolvedIsolatedHome(home, isolation))
    ])
    const socketDir = agentBrowserSocketDir
    let serveProcess = app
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
      env: isolation.env,
      electronArgs: options.executablePath
        ? getElectronIsolatedKeychainArgs()
        : getQuirkyElectronLaunchArgs(mainPath, false),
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
          ...(socketDir
            ? [
                () =>
                  rmSync(socketDir, {
                    recursive: true,
                    force: true
                  })
              ]
            : [])
        ])
      }
    }
  } catch (error) {
    const failed = app
    const socketDir = agentBrowserSocketDir
    try {
      await cleanupHeadlessHostResources([
        ...(failed
          ? [() => closeElectronAppForE2E(failed, { cleanupDaemonsForUserDataDir: userDataDir })]
          : []),
        () => cleanupE2EDaemons(userDataDir),
        () => preserveProfileLogs(userDataDir),
        () => rmSync(userDataDir, PROFILE_REMOVAL),
        ...(socketDir ? [() => rmSync(socketDir, { recursive: true, force: true })] : [])
      ])
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Headless runtime startup and cleanup failed')
    }
    throw error
  }
}
