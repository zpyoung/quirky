import { app } from 'electron'
import type { BrowserUserAgentMode } from '../../shared/browser-user-agent-mode'

export type BrowserProcessUserAgentIdentity = Readonly<{
  mode: BrowserUserAgentMode
  /** What every document, frame and worker in this process presents. */
  userAgent: string
  /** Electron's UA without the app token; Google sign-in rejects any identity claiming another browser. */
  electronUserAgent: string
}>

let identity: BrowserProcessUserAgentIdentity | null = null

const CHROMIUM_ENGINE_COMMENT = '(KHTML, like Gecko)'

export function stripElectronToken(userAgent: string): string {
  return userAgent.replace(/\s+Electron\/\S+/, '')
}

// Why gated on the engine comment: the app-token strip anchors on the nearest ")" before Chrome/, so a
// user agent without one would anchor on the OS comment and eat a real engine token. Only
// Chromium-shaped identities are cleaned; anything else is returned byte-identical.
// Why that anchor never crosses another ")": app.setName decides the app token, and dev uses a name
// containing a space ("Quirky"), which a single \S+ cannot span — it left the app name on the wire.
// Consuming only non-")" tokens keeps the match inside the gap between the engine comment and Chrome/.
function stripAppToken(userAgent: string): string {
  if (!userAgent.includes(CHROMIUM_ENGINE_COMMENT)) {
    return userAgent
  }
  return userAgent.replace(/(\)\s+)(?:[^)\s]+\s+)*?(Chrome\/)/, '$1$2')
}

// Why: Electron's default includes its runtime and app tokens, which invalidate Chrome-imported sessions.
export function cleanElectronUserAgent(userAgent: string): string {
  if (!userAgent.includes(CHROMIUM_ENGINE_COMMENT)) {
    return userAgent
  }
  return stripElectronToken(stripAppToken(userAgent))
}

/**
 * Fix the whole process's browser identity before anything can read it.
 *
 * `app.userAgentFallback` is the one default every renderer, frame and worker inherits, so this
 * must land before `ready`: a session or WebContents created first keeps the old value, and
 * workers would then disagree with documents. Both modes drop the app token, which WhatsApp Web's
 * server rejects; `clean` also drops Electron's.
 */
export function initializeBrowserProcessUserAgent(
  mode: BrowserUserAgentMode
): BrowserProcessUserAgentIdentity {
  if (identity) {
    throw new Error('Browser process user agent was already initialized')
  }
  if (app.isReady()) {
    throw new Error('Browser process user agent must be initialized before Electron readiness')
  }
  const electronUserAgent = stripAppToken(app.userAgentFallback)
  app.userAgentFallback =
    mode === 'clean' ? cleanElectronUserAgent(electronUserAgent) : electronUserAgent
  identity = Object.freeze({ mode, userAgent: app.userAgentFallback, electronUserAgent })
  return identity
}

export function isBrowserProcessUserAgentInitialized(): boolean {
  return identity !== null
}

export function getBrowserProcessUserAgentIdentity(): BrowserProcessUserAgentIdentity {
  if (!identity) {
    throw new Error('Browser process user agent is not initialized')
  }
  return identity
}

export function resetBrowserProcessUserAgentForTests(): void {
  identity = null
}
