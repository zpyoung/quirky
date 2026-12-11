import type { BrowserPagePromptTarget } from './browser-page-prompts'
import {
  browserPermissionMemory,
  type BrowserSitePermissionMemory
} from './browser-site-permission-store'
import type {
  BrowserSitePermissionDecision,
  BrowserSitePermissionKey
} from '../../shared/browser-site-permission'

type FilePermissionOwner = Extract<BrowserPagePromptTarget, { renderer: Electron.WebContents }>

export type BrowserFilePermissionDocument = {
  id: number
  memory: BrowserSitePermissionMemory
  owner: FilePermissionOwner
  isCurrent: () => boolean
}

type LiveDocument = {
  id: number
  memory: BrowserSitePermissionMemory
  matches: (owner: FilePermissionOwner) => boolean
  retire: () => void
}

const documents = new WeakMap<Electron.WebContents, LiveDocument>()
let documentId = 0

export function isBrowserFilePermissionUrl(url: string | null | undefined): boolean {
  return /^file:/i.test(url ?? '')
}

export function retireBrowserFileDocumentPermissions(guest: Electron.WebContents): void {
  documents.get(guest)?.retire()
}

export function captureBrowserFilePermissionDocument(args: {
  guest: Electron.WebContents | null
  session: Electron.Session
  siteMemory: BrowserSitePermissionMemory
  details: { isMainFrame?: boolean; requestingUrl?: string } | undefined
  resolveOwner: (guest: Electron.WebContents) => FilePermissionOwner | null
}): BrowserFilePermissionDocument | null {
  const { guest, session, siteMemory, details, resolveOwner } = args
  if (!guest || details?.isMainFrame !== true || !details.requestingUrl) {
    return null
  }
  const requestingUrl = details.requestingUrl
  const url = URL.parse(requestingUrl)
  if (url?.protocol !== 'file:' || url.hostname || url.pathname.endsWith('/')) {
    return null
  }
  try {
    if (guest.isDestroyed() || guest.session !== session || guest.getURL() !== requestingUrl) {
      return null
    }
    const owner = resolveOwner(guest)
    if (!owner || owner.renderer !== guest.hostWebContents || owner.renderer.isDestroyed()) {
      return null
    }
    const frame = guest.mainFrame
    const rendererFrame = owner.renderer.mainFrame
    const frameToken = frame.frameToken
    const rendererToken = rendererFrame.frameToken
    if (
      !frameToken ||
      !rendererToken ||
      frame.detached ||
      frame.isDestroyed() ||
      rendererFrame.detached ||
      rendererFrame.isDestroyed() ||
      frame.origin !== 'file://' ||
      frame.url !== requestingUrl ||
      browserPermissionMemory(session) !== siteMemory
    ) {
      return null
    }
    let document = documents.get(guest)
    if (!document?.matches(owner)) {
      document?.retire()
      const decisions = new Map<BrowserSitePermissionKey, BrowserSitePermissionDecision>()
      const matches = (candidate: FilePermissionOwner): boolean =>
        candidate.browserPageId === owner.browserPageId &&
        candidate.renderer === owner.renderer &&
        !guest.isDestroyed() &&
        guest.session === session &&
        guest.hostWebContents === owner.renderer &&
        !owner.renderer.isDestroyed() &&
        owner.renderer.mainFrame === rendererFrame &&
        !rendererFrame.detached &&
        !rendererFrame.isDestroyed() &&
        rendererFrame.frameToken === rendererToken &&
        guest.mainFrame === frame &&
        !frame.detached &&
        !frame.isDestroyed() &&
        frame.frameToken === frameToken &&
        frame.origin === 'file://' &&
        browserPermissionMemory(session) === siteMemory
      const retire = (): void => {
        if (documents.get(guest)?.retire !== retire) {
          return
        }
        documents.delete(guest)
        if (!guest.isDestroyed()) {
          guest.off('did-start-navigation', onNavigate)
          guest.off('did-navigate', retire)
          guest.off('render-process-gone', retire)
          guest.off('destroyed', retire)
        }
      }
      const onNavigate = (navigation: Electron.WebContentsDidStartNavigationEventParams): void => {
        // A same-URL reload can replace the document without changing its frame tree node.
        if (navigation.isMainFrame && !navigation.isSameDocument) {
          retire()
        }
      }
      document = {
        id: ++documentId,
        memory: {
          get: (_origin, key) => decisions.get(key),
          set: (_origin, keys, decision) => {
            for (const key of keys) {
              decisions.set(key, decision)
            }
          }
        },
        matches,
        retire
      }
      guest.on('did-start-navigation', onNavigate)
      guest.on('did-navigate', retire)
      guest.on('render-process-gone', retire)
      guest.on('destroyed', retire)
      documents.set(guest, document)
    }
    const captured = document
    return {
      id: captured.id,
      memory: captured.memory,
      owner,
      isCurrent: () => {
        if (documents.get(guest) !== captured) {
          return false
        }
        try {
          const currentOwner = resolveOwner(guest)
          return (
            !!currentOwner &&
            captured.matches(currentOwner) &&
            guest.getURL() === requestingUrl &&
            frame.url === requestingUrl
          )
        } catch {
          return false
        }
      }
    }
  } catch {
    // A frame can detach while Electron exposes its native properties.
    return null
  }
}
