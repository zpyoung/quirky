import { app, shell } from 'electron'

import { DOC_PREVIEW_SCHEME } from '../../shared/doc-preview-scheme'
import { isEligibleLocalCertificateHost } from '../../shared/browser-url'
import {
  BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN,
  browserExternalAppPermission
} from '../../shared/browser-site-permission'
import { browserPermissionMemory } from './browser-site-permission-store'
import { takeDirectBrowserGuestPress } from './browser-guest-input-gesture'
import {
  browserPagePromptOrigin,
  openBrowserPagePrompt,
  type BrowserPagePromptTarget
} from './browser-page-prompts'

// Web and browser-internal schemes, plus Chrome's denied list (kDeniedSchemes): handlers that run
// scripts, open shell folders or mount shares. Every other scheme belongs to an app on the computer.
const NEVER_EXTERNAL_APP_PROTOCOLS: ReadonlySet<string> = new Set([
  'about:',
  'afp:',
  'blob:',
  'chrome:',
  'data:',
  'devtools:',
  'disk:',
  'disks:',
  'file:',
  'filesystem:',
  'hcp:',
  'http:',
  'https:',
  'ie.http:',
  'javascript:',
  'ms-help:',
  'nntp:',
  'res:',
  'shell:',
  'vbscript:',
  'view-source:',
  'vnd.ms.radio:',
  `${DOC_PREVIEW_SCHEME}:`
])

export function toBrowserExternalAppUrl(rawUrl: string | undefined): URL | null {
  if (!rawUrl) {
    return null
  }
  try {
    const url = new URL(rawUrl)
    return NEVER_EXTERNAL_APP_PROTOCOLS.has(url.protocol) ? null : url
  } catch {
    return null
  }
}

function externalAppName(url: string): string | null {
  // Why: Linux reports a .desktop file id, not a name people recognise.
  if (process.platform === 'linux') {
    return null
  }
  try {
    return app.getApplicationNameForProtocol(url) || null
  } catch {
    return null
  }
}

/** URL of the frame that started a navigation, or null when Electron cannot say. */
export function initiatingFrameUrl(frame: Electron.WebFrameMain | null | undefined): string | null {
  try {
    if (
      !frame ||
      frame.isDestroyed() ||
      (frame.origin === 'null' && !frame.url.startsWith('file:'))
    ) {
      return null
    }
    return frame.url
  } catch {
    // A disposed frame throws on access.
    return null
  }
}

async function launchExternalApp(url: string): Promise<'failed' | undefined> {
  try {
    await shell.openExternal(url)
    return undefined
  } catch (error) {
    console.warn('[browser] Could not open link in another app:', error)
    return 'failed'
  }
}

export async function openStreamedExternalAppLink(rawUrl: string): Promise<boolean> {
  const url = toBrowserExternalAppUrl(rawUrl)
  return url ? (await launchExternalApp(url.href)) !== 'failed' : false
}

const unattendedLaunchesSpent = new WeakSet<Electron.WebContents>()

export function noteBrowserStartedLoadCommitted(guest: Electron.WebContents): void {
  unattendedLaunchesSpent.delete(guest)
}

/**
 * Asks the window showing the page whether to open the link in its app; Quirky launches it only on
 * a yes. Returns false when refused without asking: a web scheme, or no window on this machine (a
 * page streamed from a server must never launch apps on that server).
 */
export function requestBrowserExternalAppLaunch(args: {
  /** The page or popup contents that asked. */
  requester: Electron.WebContents
  target: BrowserPagePromptTarget | null
  rawUrl: string | undefined
  /** URL of the frame that asked; null shows the prompt without naming a site. */
  requestingUrl: () => string | null
  allowUnattended?: boolean
}): boolean {
  const { requester, target } = args
  const url = toBrowserExternalAppUrl(args.rawUrl)
  if (!url || !target || requester.isDestroyed()) {
    return false
  }
  const streamed = typeof target === 'object' && 'streamGuestId' in target
  const requestingUrl = args.requestingUrl()
  const origin = browserPagePromptOrigin(requestingUrl)
  const site =
    requestingUrl?.startsWith('file:') ||
    requestingUrl === BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN
      ? BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN
      : origin
  const canRemember =
    site === BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN ||
    Boolean(
      origin &&
      (origin.startsWith('https:') ||
        (origin.startsWith('http:') && isEligibleLocalCertificateHost(new URL(origin).hostname)))
    )
  const memory =
    !streamed && target !== 'awaiting-registration' && canRemember
      ? browserPermissionMemory(requester.session)
      : undefined
  const rememberSite = memory ? site : null
  const scheme = url.protocol.slice(0, -1)
  const permission = browserExternalAppPermission(scheme)
  const ask = (): ReturnType<typeof openBrowserPagePrompt> =>
    openBrowserPagePrompt({
      kind: 'external-app',
      requester,
      target,
      details: () => ({
        appName: streamed ? null : externalAppName(url.href),
        scheme,
        origin,
        ...(rememberSite ? { rememberSite } : {}),
        ...(streamed ? { url: url.href } : {})
      }),
      parseAnswer: (value) => (value === true || value === 'always' ? value : undefined),
      settle: (answer) => {
        if (!answer || streamed) {
          return undefined
        }
        if (answer === 'always' && rememberSite) {
          memory?.set(rememberSite, [permission], 'allow')
        }
        unattendedLaunchesSpent.add(requester)
        return launchExternalApp(url.href)
      }
    })
  const directPress = takeDirectBrowserGuestPress(requester)
  if (rememberSite && memory?.get(rememberSite, permission) === 'allow') {
    const unattended =
      args.allowUnattended === true &&
      origin === rememberSite &&
      requester.mainFrame.origin === rememberSite
    if (!directPress && unattended && unattendedLaunchesSpent.has(requester)) {
      return true
    }
    if (directPress || unattended) {
      unattendedLaunchesSpent.add(requester)
      if (!externalAppName(url.href)) {
        return ask() !== 'no-window'
      }
      const pageUrl = requester.getURL()
      void launchExternalApp(url.href).then((result) => {
        if (result === 'failed' && !requester.isDestroyed() && requester.getURL() === pageUrl) {
          ask()
        }
      })
      return true
    }
  }
  return ask() !== 'no-window'
}
