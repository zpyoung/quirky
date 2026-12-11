import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { extensionDocumentOrigin } from '../../../../shared/browser-extension-surfaces'
import { redactKagiSessionToken } from '../../../../shared/browser-url'
import { QUIRKY_BROWSER_BLANK_URL } from '../../../../shared/constants'
import { isBrowserNetworkUrl } from './chromium-pattern'
import { extensionTabId, type ExtensionTabSnapshot } from './tabs-api'

export const frameQuery = z
  .strictObject({
    tabId: extensionTabId.optional(),
    frameId: extensionTabId.optional(),
    documentId: z.uuid().optional(),
    processId: z.number().int().optional()
  })
  .refine(
    ({ tabId, frameId, documentId }) =>
      documentId !== undefined || (tabId !== undefined && frameId !== undefined)
  )
export const allFramesQuery = z.strictObject({ tabId: extensionTabId })

export const navigationEvents = [
  'onBeforeNavigate',
  'onCommitted',
  'onDOMContentLoaded',
  'onCompleted',
  'onErrorOccurred',
  'onHistoryStateUpdated',
  'onReferenceFragmentUpdated'
] as const

type NavigationEventName = (typeof navigationEvents)[number]
type Document = { id: string; url: string }
const documents = new WeakMap<Electron.WebFrameMain, Document>()
const observed = new WeakSet<Electron.WebContents>()

function documentFor(frame: Electron.WebFrameMain): Document {
  const existing = documents.get(frame)
  if (existing) {
    return existing
  }
  const document = { id: randomUUID(), url: frame.url }
  documents.set(frame, document)
  return document
}

type FrameProjection = {
  url: string
  frameId: number
  parentFrameId: number
  frameType: 'sub_frame' | 'outermost_frame'
  documentLifecycle: 'active'
  processId: number
  parentDocumentId: string | undefined
}
type DocumentFrame = FrameProjection & { documentId: string; errorOccurred: false }

function visibleUrl(raw: string, id: string): string | null {
  if (raw === QUIRKY_BROWSER_BLANK_URL) {
    return 'about:blank'
  }
  if (raw === 'about:blank' || raw === 'about:srcdoc') {
    return raw
  }
  try {
    const url = new URL(raw)
    if (!isBrowserNetworkUrl(url) && extensionDocumentOrigin(raw) !== `chrome-extension://${id}`) {
      return null
    }
    url.username = ''
    url.password = ''
    return redactKagiSessionToken(url.href)
  } catch {
    return null
  }
}

function projectFrame(
  frame: Electron.WebFrameMain,
  id: string,
  raw = frame.url
): FrameProjection | null {
  const url = visibleUrl(raw, id)
  if (url === null) {
    return null
  }
  const parent = frame.parent
  for (let ancestor = parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.detached || ancestor.isDestroyed() || visibleUrl(ancestor.url, id) === null) {
      return null
    }
  }
  return {
    url,
    frameId: parent ? frame.frameTreeNodeId : 0,
    parentFrameId: parent ? (parent.parent ? parent.frameTreeNodeId : 0) : -1,
    frameType: parent ? 'sub_frame' : 'outermost_frame',
    documentLifecycle: 'active',
    processId: frame.processId,
    parentDocumentId: parent ? documentFor(parent).id : undefined
  }
}

function* liveFrames(snapshot: ExtensionTabSnapshot, session: object, tabId: number | undefined) {
  for (const tab of snapshot.tabs) {
    const guest = tab.guest
    if (
      (tabId === undefined || tab.id === tabId) &&
      guest &&
      !guest.isDestroyed() &&
      guest.session === session
    ) {
      yield* guest.mainFrame.framesInSubtree
    }
  }
}

export function getExtensionFrames(
  snapshot: ExtensionTabSnapshot,
  session: object,
  id: string,
  tabId: number
): DocumentFrame[] | null {
  const result: DocumentFrame[] = []
  for (const frame of liveFrames(snapshot, session, tabId)) {
    if (frame.isDestroyed() || frame.detached) {
      continue
    }
    const details = projectFrame(frame, id)
    if (details) {
      result.push({ ...details, documentId: documentFor(frame).id, errorOccurred: false })
    }
  }
  return result.length ? result : null
}

export function getExtensionFrame(
  snapshot: ExtensionTabSnapshot,
  session: object,
  id: string,
  query: z.infer<typeof frameQuery>
): DocumentFrame | null {
  for (const frame of liveFrames(snapshot, session, query.tabId)) {
    if (frame.isDestroyed() || frame.detached) {
      continue
    }
    const details = projectFrame(frame, id)
    if (
      !details ||
      (query.frameId !== undefined && details.frameId !== query.frameId) ||
      (query.processId !== undefined &&
        query.processId !== -1 &&
        details.processId !== query.processId)
    ) {
      continue
    }
    const documentId = documentFor(frame).id
    if (query.documentId === undefined || query.documentId === documentId) {
      return { ...details, documentId, errorOccurred: false }
    }
  }
  return null
}

export type NavigationEvent = {
  name: NavigationEventName
  detailsFor: (extensionId: string, tabId: number) => object | null
}

export function observeExtensionNavigation(
  guest: Electron.WebContents,
  lookup: (processId: number, routingId: number) => Electron.WebFrameMain | undefined,
  emit: (event: NavigationEvent) => void
): void {
  if (observed.has(guest)) {
    return
  }
  observed.add(guest)
  const live = (frame: Electron.WebFrameMain | null | undefined): frame is Electron.WebFrameMain =>
    !!frame && !frame.isDestroyed() && !frame.detached && frame.top === guest.mainFrame
  const send = (
    name: NavigationEventName,
    frame: Electron.WebFrameMain,
    raw: string,
    extra?: object
  ) => {
    const timeStamp = Date.now()
    emit({
      name,
      detailsFor: (id, tabId) => {
        const details = projectFrame(frame, id, raw)
        return (
          details && {
            ...details,
            tabId,
            timeStamp,
            ...(name === 'onBeforeNavigate' || name === 'onErrorOccurred'
              ? {}
              : { documentId: documentFor(frame).id }),
            ...extra
          }
        )
      }
    })
  }
  const domReady = (frame: Electron.WebFrameMain) => {
    if (live(frame)) {
      send('onDOMContentLoaded', frame, frame.url)
    }
  }
  guest.on('did-start-navigation', ({ frame, url, isSameDocument }) => {
    if (live(frame) && !isSameDocument) {
      send('onBeforeNavigate', frame, url)
    }
  })
  const transition = { transitionType: 'link', transitionQualifiers: [] }
  guest.on('did-frame-navigate', (_event, url, _code, _status, _main, process, routing) => {
    const frame = lookup(process, routing)
    if (live(frame)) {
      documents.set(frame, { id: randomUUID(), url })
      send('onCommitted', frame, url, transition)
    }
  })
  guest.on('did-navigate-in-page', (_event, url, _main, process, routing) => {
    const frame = lookup(process, routing)
    if (live(frame)) {
      const document = documentFor(frame)
      const previous = document.url
      document.url = url
      const fragmentOnly = previous !== url && previous.split('#', 1)[0] === url.split('#', 1)[0]
      send(
        fragmentOnly ? 'onReferenceFragmentUpdated' : 'onHistoryStateUpdated',
        frame,
        url,
        transition
      )
    }
  })
  guest.on('dom-ready', () => domReady(guest.mainFrame))
  guest.on('frame-created', (_event, { frame }) => {
    if (frame?.parent) {
      frame.on('dom-ready', () => domReady(frame))
    }
  })
  guest.on('did-frame-finish-load', (_event, _main, process, routing) => {
    const frame = lookup(process, routing)
    if (live(frame)) {
      send('onCompleted', frame, frame.url)
    }
  })
  guest.on('did-fail-load', (_event, _code, description, url, main, process, routing) => {
    const frame = main ? guest.mainFrame : lookup(process, routing)
    if (live(frame)) {
      send('onErrorOccurred', frame, url, {
        error: /^(net::)?ERR_[A-Z0-9_]+$/.test(description)
          ? description.startsWith('net::')
            ? description
            : `net::${description}`
          : 'net::ERR_FAILED'
      })
    }
  })
}
