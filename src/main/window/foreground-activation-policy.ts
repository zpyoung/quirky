import { app as electronApp, type BrowserWindow } from 'electron'

/**
 * Foreground policy for automated launches (E2E, benchmarks, agent-driven dev
 * validation). These runs may use the machine, but must never take the OS
 * foreground away from whatever the developer is doing.
 *
 * QUIRKY_BACKGROUND_LAUNCH=1 keeps automation off screen. Native-focus specs
 * can use QUIRKY_E2E_FOREGROUND=1 only without an explicit background request.
 * The hosted-Xvfb terminal benchmark explicitly presents after startup; see tests/AGENTS.md.
 * This policy still suppresses its automatic reveals and foreground activation.
 * quirkyd's browser sidecar (QUIRKY_QUIRKYD_SIDECAR=1) is held to the same explicit request.
 */

type ActivationPolicyApp = {
  dock?: { hide: () => void; show?: () => Promise<void> }
  setActivationPolicy: (policy: 'accessory' | 'prohibited' | 'regular') => void
}

/** Reads QUIRKY_BACKGROUND_LAUNCH, QUIRKY_QUIRKYD_SIDECAR, QUIRKY_E2E_FOREGROUND, QUIRKY_E2E_HEADLESS, QUIRKY_E2E_HEADFUL. */
type PolicyEnv = Readonly<Record<string, string | undefined>>

/** quirkyd's headless browser provider: a serve process on a throwaway profile that no user drives. */
export function isQuirkydSidecarLaunch(env: PolicyEnv = process.env): boolean {
  return env.QUIRKY_QUIRKYD_SIDECAR === '1'
}

function isExplicitBackgroundLaunch(env: PolicyEnv): boolean {
  return env.QUIRKY_BACKGROUND_LAUNCH === '1' || isQuirkydSidecarLaunch(env)
}

/** True when this process must not steal focus, raise windows, or activate the app. */
export function isBackgroundLaunch(env: PolicyEnv = process.env): boolean {
  if (isExplicitBackgroundLaunch(env)) {
    return true
  }
  if (env.QUIRKY_E2E_FOREGROUND === '1') {
    return false
  }
  return env.QUIRKY_E2E_HEADLESS === '1' || env.QUIRKY_E2E_HEADFUL === '1'
}

/** Suppresses automatic presentation on launch; this is not a query of current window visibility. */
export function isWindowlessLaunch(env: PolicyEnv = process.env): boolean {
  return (
    isExplicitBackgroundLaunch(env) ||
    (isBackgroundLaunch(env) && env.QUIRKY_E2E_HEADLESS === '1' && env.QUIRKY_E2E_HEADFUL !== '1')
  )
}

type ActivationPolicyOptions = {
  app?: ActivationPolicyApp
  env?: PolicyEnv
  platform?: NodeJS.Platform
  /** `quirky serve` with no desktop window open: a server, not an app to switch to or quit. */
  serveWithoutDesktopWindow?: boolean
  warn?: (message: string, error: unknown) => void
}

/**
 * macOS: a windowless run still claims a Dock tile and the menu bar as it starts
 * and exits. `accessory` drops both while leaving programmatic activation intact.
 */
export function applyBackgroundActivationPolicy(options: ActivationPolicyOptions = {}): boolean {
  const platform = options.platform ?? process.platform
  if (
    platform !== 'darwin' ||
    !(options.serveWithoutDesktopWindow || isWindowlessLaunch(options.env ?? process.env))
  ) {
    return false
  }
  try {
    const app = options.app ?? electronApp
    app.dock?.hide()
    app.setActivationPolicy('accessory')
    return true
  } catch (error) {
    options.warn?.('[window] Failed to apply background activation policy', error)
    return false
  }
}

/** Gives a serve process its Dock tile and menu bar back while it hosts a desktop window. */
export function applyServeDesktopWindowActivationPolicy(
  options: Omit<ActivationPolicyOptions, 'serveWithoutDesktopWindow'> = {}
): boolean {
  const platform = options.platform ?? process.platform
  // dock.show() activates the app, so automated launches keep the accessory policy.
  if (platform !== 'darwin' || isBackgroundLaunch(options.env ?? process.env)) {
    return false
  }
  try {
    const app = options.app ?? electronApp
    app.setActivationPolicy('regular')
    void app.dock?.show?.().catch((error: unknown) => {
      options.warn?.('[window] Failed to show the Dock icon', error)
    })
    return true
  } catch (error) {
    options.warn?.('[window] Failed to apply foreground activation policy', error)
    return false
  }
}

/**
 * Reveal a window without taking the foreground: hidden entirely when windowless,
 * `showInactive()` for explicitly headful E2E runs.
 */
export function showWindowWithoutStealingFocus(
  window: BrowserWindow,
  env: PolicyEnv = process.env
): void {
  if (window.isDestroyed()) {
    return
  }
  if (isWindowlessLaunch(env)) {
    return
  }
  if (isBackgroundLaunch(env)) {
    window.showInactive()
    return
  }
  window.show()
}
