import type { BrowserWindow } from 'electron'
import { beforeEach, expect, vi, type Mock } from 'vitest'
import type * as Updater from './updater'
import type { UpdaterSetupOptions } from './updater'
import { loadUpdaterModule, warmUpdaterModule } from './updater-test-module-loader'

const mocks = await vi.hoisted(async () =>
  (await import('./updater-test-harness')).createUpdaterMocks()
)

vi.mock('electron', () => mocks.moduleFactories.electron())
vi.mock('electron-updater', () => mocks.moduleFactories.electronUpdater())
vi.mock('./electron-updater-loader', () => mocks.moduleFactories.electronUpdaterLoader())
vi.mock('@electron-toolkit/utils', () => mocks.moduleFactories.electronToolkitUtils())
vi.mock('./ipc/pty/kill-all', () => mocks.moduleFactories.ptyKillAll())
vi.mock('./linux-update-package-type', () => mocks.moduleFactories.linuxUpdatePackageType())
vi.mock('./updater-lifecycle-diagnostics', () =>
  mocks.moduleFactories.updaterLifecycleDiagnostics()
)
vi.mock('./update-install-exit-watchdog', () => mocks.moduleFactories.updateInstallExitWatchdog())
vi.mock('./updater-prerelease-feed', () => mocks.moduleFactories.updaterPrereleaseFeed())
vi.mock('./local-builds/local-build-switch', () => mocks.moduleFactories.localBuildSwitch())
vi.mock('./local-builds/local-build-feed-server', () =>
  mocks.moduleFactories.localBuildFeedServer()
)

warmUpdaterModule()

/** The updater mock graph; importing this module also registers the module mocks. */
export const updaterMocks = mocks

export function useUpdaterDefaults(): void {
  beforeEach(() => {
    mocks.resetUpdaterMocks()
  })
}

export const RELEASES_URL = 'https://github.com/zpyoung/quirky/releases'
export const LATEST_FEED = `${RELEASES_URL}/latest/download`
export const tagFeed = (tag: string): string => `${RELEASES_URL}/download/${tag}`
export const genericFeed = (url: string) => ({ provider: 'generic', url })

export const MISSING_MANIFEST = 'Cannot find channel "latest-mac.yml" update info: HttpError: 404'
export const UNREACHABLE_MESSAGE = "Couldn't reach the update server. Try again in a few minutes."

/** An update check that already happened, so setup starts no background check. */
export const checkedRecently: UpdaterSetupOptions = { getLastUpdateCheckAt: () => Date.now() }

export async function startUpdater(
  options?: UpdaterSetupOptions,
  send: Mock = vi.fn()
): Promise<typeof Updater & { send: Mock }> {
  const updater = await loadUpdaterModule()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the updater only reaches the window through webContents.send.
  const window = { webContents: { send } } as unknown as BrowserWindow
  updater.setupAutoUpdater(window, options)
  return { ...updater, send }
}

export function sentStatuses(send: Mock) {
  return send.mock.calls
    .filter(([channel]) => channel === 'updater:status')
    .map(([, status]) => status)
}

export function expectFeed(url: string): void {
  expect(mocks.autoUpdaterMock.setFeedURL).toHaveBeenLastCalledWith(genericFeed(url))
}

export async function waitForChecks(count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(mocks.autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(count)
  })
}

/** Asserts the next automatic check is one hour out: not at 59 minutes, launched at 60. */
export async function expectRetryAfterOneHour(checksSoFar: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(59 * 60 * 1000)
  expect(mocks.autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(checksSoFar)
  await vi.advanceTimersByTimeAsync(60 * 1000)
  // Not waitFor: under fake timers it advances the clock and would accept a late retry.
  expect(mocks.autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(checksSoFar + 1)
}

export type CheckStep = {
  /** Emit `checking-for-update` synchronously; defaults to true. */
  checking?: boolean
  emit?: {
    event: 'error' | 'update-available' | 'update-not-available'
    payload?: unknown
    /** Delay in ms, or 'now' for synchronous; a microtask when omitted. */
    after?: number | 'now'
  }
  /** How the check's promise ends; resolves when omitted, rejects with an Error. */
  returns?: 'resolve' | 'hang' | Error
}

export const offering = (version: string): CheckStep => ({
  emit: { event: 'update-available', payload: { version } }
})

/** Makes the Nth `checkForUpdates` call play the Nth step; the last step repeats. */
export function scriptChecks(...steps: CheckStep[]): void {
  const { autoUpdaterMock } = mocks
  autoUpdaterMock.checkForUpdates.mockImplementation(() => {
    const index = Math.min(autoUpdaterMock.checkForUpdates.mock.calls.length, steps.length) - 1
    const { checking = true, emit, returns = 'resolve' } = steps[index]
    if (checking) {
      autoUpdaterMock.emit('checking-for-update')
    }
    if (emit) {
      const fire = (): void => {
        const args = emit.payload === undefined ? [] : [emit.payload]
        autoUpdaterMock.emit(emit.event, ...args)
      }
      if (emit.after === 'now') {
        fire()
      } else if (emit.after === undefined) {
        queueMicrotask(fire)
      } else {
        setTimeout(fire, emit.after)
      }
    }
    if (returns === 'hang') {
      return new Promise(() => {})
    }
    return returns instanceof Error ? Promise.reject(returns) : Promise.resolve(undefined)
  })
}

export function pending<T = void>() {
  let resolve: (value: T) => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

/** Runs Squirrel's native listeners in registration order, as its EventEmitter would. */
export function emitNative(event: string, ...args: unknown[]): void {
  for (const [name, handler] of mocks.nativeUpdaterMock.on.mock.calls) {
    if (name === event && typeof handler === 'function') {
      handler(...args)
    }
  }
}

/** Squirrel.Mac reports the bundle staged; only macOS listens for it. */
export function squirrelStaged(): void {
  if (process.platform === 'darwin') {
    expect(mocks.nativeUpdaterMock.on).toHaveBeenCalledWith(
      'update-downloaded',
      expect.any(Function)
    )
  }
  emitNative('update-downloaded')
}
