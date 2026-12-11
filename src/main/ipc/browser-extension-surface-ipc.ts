import { BrowserWindow, ipcMain, webContents, type Session, type WebContents } from 'electron'
import { z } from 'zod'
import { CHROME_EXTENSION_ID_PATTERN } from '../../shared/browser-extensions'
import {
  BROWSER_EXTENSION_ACTIONS_CHANGED_CHANNEL,
  BROWSER_EXTENSION_SURFACE_CHANNEL,
  BROWSER_EXTENSION_SURFACE_REQUESTED_CHANNEL,
  type BrowserExtensionActionItem,
  type BrowserExtensionSurfaceKind,
  type BrowserExtensionSurfaceReply,
  type BrowserExtensionSurfaceRequestEvent
} from '../../shared/browser-extension-surfaces'
import { isAgentInjectingInput } from '../browser/agent-input-injection'
import {
  hasExtensionAction,
  readExtensionAction,
  registerExtensionActionUI
} from '../browser/extensions/api-runtime/action-api'
import {
  getActiveExtensionPageId,
  getExtensionPageSelection
} from '../browser/extensions/api-runtime/browser-tabs'
import {
  readSidePanelDocument,
  registerExtensionSidePanelUI,
  type SidePanelDocument
} from '../browser/extensions/api-runtime/side-panel-api'
import type { ExtensionProtocolSession } from '../browser/extensions/api-runtime/worker-api-host'
import type { ExtensionActionGesture } from '../browser/extensions/api-runtime/worker-events'
import { bindVisibleExtensionCaptureDocument } from '../browser/extensions/api-runtime/tab-capture'
import { getBrowserExtensionPageTarget } from '../browser/extensions/browser-extension-page-target'
import type { BrowserExtensionProfile } from '../browser/extensions/browser-extension-profile'
import {
  closeBrowserExtensionPanels,
  closeBrowserExtensionSurface,
  grantBrowserExtensionSurface
} from '../browser/extensions/browser-extension-surface-admission'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

const pageId = z.string().min(1).max(256)
const extensionId = z.string().regex(CHROME_EXTENSION_ID_PATTERN)
const requestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('list'), browserPageId: pageId }),
  z.strictObject({ kind: z.literal('activate'), browserPageId: pageId, extensionId }),
  z.strictObject({ kind: z.literal('openPanel'), browserPageId: pageId, extensionId }),
  z.strictObject({ kind: z.literal('close'), token: z.uuid() })
])

type Target = {
  browserPageId: string
  host: WebContents
  page: WebContents
  partition: string
  profile: BrowserExtensionProfile
  window: BrowserWindow
  session: Session
  isCurrent: () => boolean
}

function resolveTarget(
  host: WebContents,
  browserPageId: string,
  requireForeground = true
): Target | null {
  const window = BrowserWindow.fromWebContents(host)
  const owner = getBrowserExtensionPageTarget(host, browserPageId)
  const selection = getExtensionPageSelection(host)
  if (
    !window ||
    !owner ||
    (requireForeground && getActiveExtensionPageId(host) !== browserPageId)
  ) {
    return null
  }
  const { guest: page, partition, profile } = owner
  const session = page.session
  const isCurrent = () =>
    !window.isDestroyed() &&
    (!requireForeground ||
      (window.isVisible() &&
        !window.isMinimized() &&
        window.isFocused() &&
        getExtensionPageSelection(host) === selection)) &&
    !page.isDestroyed() &&
    page.session === session &&
    isTrustedBrowserRenderer(host) &&
    getBrowserExtensionPageTarget(host, browserPageId)?.guest === page
  return isCurrent()
    ? { browserPageId, host, page, partition, profile, window, session, isCurrent }
    : null
}

type ActionInput = {
  target: Target
  time: number
  captureCurrent?: () => boolean
}
const actionInputs = new WeakMap<WebContents, { input?: ActionInput }>()

function watchActionInput(host: WebContents): void {
  if (actionInputs.has(host)) {
    return
  }
  const state: { input?: ActionInput } = {}
  actionInputs.set(host, state)
  function record(event: Electron.Event): void {
    if (event.defaultPrevented || isAgentInjectingInput(host)) {
      return
    }
    const selected = getActiveExtensionPageId(host)
    const target = selected && resolveTarget(host, selected)
    state.input = target
      ? {
          target,
          time: Date.now(),
          captureCurrent: bindVisibleExtensionCaptureDocument(target.page)
        }
      : undefined
  }
  host.on('before-mouse-event', (event, input) => {
    if (input.type === 'mouseUp' && input.button === 'left') {
      record(event)
    }
  })
  host.on('before-input-event', (event, input) => {
    if (
      !input.isAutoRepeat &&
      !input.isComposing &&
      !input.meta &&
      !input.control &&
      !input.alt &&
      ((input.type === 'keyDown' && input.key === 'Enter') ||
        (input.type === 'keyUp' && input.code === 'Space'))
    ) {
      record(event)
    }
  })
  host.on('did-start-navigation', (details) => {
    if (details.isMainFrame) {
      state.input = undefined
    }
  })
}

// The chrome button only invokes this path on a trusted click. Consume the native receipt
// before any async work; a renderer request alone does not authorize a worker gesture.
function takeActionInput(target: Target): ExtensionActionGesture | undefined {
  const state = actionInputs.get(target.host)
  const input = state?.input
  if (!state || !input) {
    return undefined
  }
  state.input = undefined
  if (
    input.target.page !== target.page ||
    input.target.window !== target.window ||
    input.target.session !== target.session ||
    Date.now() - input.time > 750 ||
    !input.target.isCurrent()
  ) {
    return undefined
  }
  return {
    id: target.page.id,
    contents: target.page,
    windowId: target.window.id,
    expires: input.time + 3_000,
    current: input.target.isCurrent,
    captureCurrent: input.captureCurrent
  }
}

function sidePanel(target: Target, extension: Electron.Extension) {
  const api = target.profile.apiForRuntime(target.session)
  return (
    api?.sidePanel(extension, target.page) ?? {
      document: readSidePanelDocument(extension, undefined, target.page),
      opensOnAction: false
    }
  )
}

function grantPanel(
  target: Target,
  extension: Electron.Extension,
  panel: SidePanelDocument,
  onResult?: (opened: boolean) => void
) {
  return grantBrowserExtensionSurface({
    ...target,
    extension,
    url: panel.url,
    panel: { scope: panel.scope, windowId: target.window.id },
    isTargetCurrent: () => {
      if (!target.isCurrent()) {
        return false
      }
      const current = sidePanel(target, extension).document
      return current?.url === panel.url && current.scope === panel.scope
    },
    onResult
  })
}

function requestSurface(
  target: Target,
  name: string,
  kind: BrowserExtensionSurfaceKind,
  surface: BrowserExtensionSurfaceRequestEvent['surface']
): void {
  try {
    target.host.send(BROWSER_EXTENSION_SURFACE_REQUESTED_CHANNEL, {
      browserPageId: target.browserPageId,
      name,
      kind,
      surface
    } satisfies BrowserExtensionSurfaceRequestEvent)
  } catch {
    closeBrowserExtensionSurface(target.host, surface.token)
  }
}

function findTarget(
  session: ExtensionProtocolSession,
  tabId: number,
  windowId: number
): Target | null {
  const page = webContents.fromId(tabId)
  const host = page && !page.isDestroyed() ? page.hostWebContents : null
  const browserPageId = host ? getActiveExtensionPageId(host) : undefined
  const target = host && browserPageId ? resolveTarget(host, browserPageId) : null
  return target &&
    target.page === page &&
    target.session === session &&
    target.window.id === windowId
    ? target
    : null
}

async function handleRequest(
  host: WebContents,
  raw: unknown
): Promise<BrowserExtensionSurfaceReply> {
  const parsed = requestSchema.safeParse(raw)
  if (!parsed.success) {
    return null
  }
  const request = parsed.data
  if (request.kind === 'close') {
    closeBrowserExtensionSurface(host, request.token)
    return null
  }
  const target = resolveTarget(host, request.browserPageId, request.kind !== 'list')
  if (!target) {
    return null
  }
  const gesture = request.kind === 'list' ? undefined : takeActionInput(target)
  if (request.kind === 'list') {
    watchActionInput(host)
  } else if (!gesture) {
    return null
  }
  const { page, session, profile } = target
  const configured = await profile.list()
  if (!target.isCurrent()) {
    return null
  }
  if (request.kind === 'list') {
    const items: BrowserExtensionActionItem[] = []
    for (const entry of configured) {
      const extension = entry.enabled ? session.extensions.getExtension(entry.id) : null
      if (!extension) {
        continue
      }
      const action = readExtensionAction(session, extension, page)
      const panel = sidePanel(target, extension)
      const mode = hasExtensionAction(extension)
        ? panel.opensOnAction
          ? 'sidePanel'
          : action.popup
            ? 'popup'
            : 'click'
        : null
      if (mode || panel.document) {
        items.push({
          id: extension.id,
          name: extension.name,
          title: action.title || extension.name,
          action: mode,
          enabled: action.enabled,
          sidePanel: Boolean(panel.document)
        })
      }
    }
    return { items }
  }
  if (!gesture || gesture.expires < Date.now() || !gesture.current()) {
    return null
  }
  const entry = configured.find((item) => item.enabled && item.id === request.extensionId)
  const extension = entry ? session.extensions.getExtension(entry.id) : null
  if (!extension) {
    return null
  }
  const panel = sidePanel(target, extension)
  if (request.kind === 'openPanel') {
    return panel.document
      ? { kind: 'sidePanel', surface: grantPanel(target, extension, panel.document) }
      : null
  }
  const action = readExtensionAction(session, extension, page)
  if (!action.enabled || !hasExtensionAction(extension)) {
    return null
  }
  if (panel.opensOnAction && panel.document) {
    if (closeBrowserExtensionPanels({ session, extension, page, toggle: true })) {
      return { activated: true }
    }
    return { kind: 'sidePanel', surface: grantPanel(target, extension, panel.document) }
  }
  if (action.popup) {
    return {
      kind: 'popup',
      surface: grantBrowserExtensionSurface({
        ...target,
        extension,
        url: action.popup,
        isTargetCurrent: target.isCurrent
      })
    }
  }
  return profile.apiForRuntime(session)?.activateAction(extension, gesture)
    ? { activated: true }
    : null
}

export function registerBrowserExtensionSurfaceHandlers(): void {
  registerExtensionActionUI(
    ({ session, extension, tabId, windowId, url }) => {
      const target = findTarget(session, tabId, windowId)
      if (!target) {
        return Promise.resolve(false)
      }
      const result = Promise.withResolvers<boolean>()
      const surface = grantBrowserExtensionSurface({
        ...target,
        extension,
        url,
        isTargetCurrent: target.isCurrent,
        onResult: result.resolve
      })
      requestSurface(
        target,
        readExtensionAction(session, extension, target.page).title || extension.name,
        'popup',
        surface
      )
      return result.promise
    },
    (session) => {
      for (const window of BrowserWindow.getAllWindows()) {
        const host = window.webContents
        const pageId = getActiveExtensionPageId(host)
        if (
          pageId &&
          isTrustedBrowserRenderer(host) &&
          getBrowserExtensionPageTarget(host, pageId)?.guest.session === session
        ) {
          host.send(BROWSER_EXTENSION_ACTIONS_CHANGED_CHANNEL, pageId)
        }
      }
    }
  )
  registerExtensionSidePanelUI({
    open: ({ session, extension }, tab, document) => {
      const target = findTarget(session, tab.id, tab.windowId)
      if (!target || target.page !== tab.contents) {
        return Promise.resolve(false)
      }
      const result = Promise.withResolvers<boolean>()
      requestSurface(
        target,
        extension.name,
        'sidePanel',
        grantPanel(target, extension, document, result.resolve)
      )
      return result.promise
    },
    close: ({ session, extension }, windowId, tab) => {
      const page = tab ? webContents.fromId(tab.id) : undefined
      if (
        (tab && (!page || page !== tab.contents || page.session !== session)) ||
        (page && page.isDestroyed())
      ) {
        return false
      }
      return closeBrowserExtensionPanels({
        session,
        extension,
        windowId,
        page: page ?? undefined,
        scope: tab ? 'tab' : 'window'
      })
    },
    optionsChanged: ({ session, extension }) => {
      closeBrowserExtensionPanels({ session, extension, onlyStale: true })
    }
  })
  ipcMain.removeHandler(BROWSER_EXTENSION_SURFACE_CHANNEL)
  ipcMain.handle(
    BROWSER_EXTENSION_SURFACE_CHANNEL,
    (event, raw: unknown): Promise<BrowserExtensionSurfaceReply> | null => {
      const { sender, senderFrame } = event
      if (!isTrustedBrowserRenderer(sender) || !senderFrame || senderFrame !== sender.mainFrame) {
        return null
      }
      return handleRequest(sender, raw).catch(() => null)
    }
  )
}
