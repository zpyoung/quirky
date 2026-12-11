import { randomUUID } from 'node:crypto'
import { BrowserWindow } from 'electron'
import {
  BROWSER_EXTENSION_SURFACE_REQUESTED_CHANNEL,
  type BrowserExtensionSurfaceRequestEvent
} from '../../../shared/browser-extension-surfaces'
import type {
  BrowserExtensionGuestMenu,
  BrowserExtensionGuestMenuRow
} from '../../../shared/browser-guest-events'
import {
  KEYBINDING_DEFINITIONS,
  keybindingMatchesAction,
  type KeybindingOverrides
} from '../../../shared/keybindings'
import { isTrustedBrowserRenderer } from '../../ipc/browser-renderer-trust'
import { isAgentInjectingInput } from '../agent-input-injection'
import { extensionTabIdForGuest, getActiveExtensionPageId } from './api-runtime/browser-tabs'
import { readContextMenuTarget } from './api-runtime/context-menus'
import { browserExtensionOwnerForSession } from './browser-extension-sessions'
import { grantBrowserExtensionSurface } from './browser-extension-surface-admission'

const menus = new WeakMap<
  Electron.WebContents,
  {
    guest: Electron.WebContents
    id: string
    expires: number
    valid: () => boolean
    actions: (() => void)[]
  }
>()

export function clearExtensionGuestMenu(
  host: Electron.WebContents,
  guest: Electron.WebContents
): void {
  if (menus.get(host)?.guest === guest) {
    menus.delete(host)
  }
}

export function buildExtensionGuestMenu(
  host: Electron.WebContents,
  guest: Electron.WebContents,
  params: Electron.ContextMenuParams
): BrowserExtensionGuestMenu | undefined {
  menus.delete(host)
  if (
    guest.hostWebContents !== host ||
    !isTrustedBrowserRenderer(host) ||
    isAgentInjectingInput(guest)
  ) {
    return undefined
  }
  const owner = browserExtensionOwnerForSession(guest.session)
  const api = owner?.profile.apiForRuntime(guest.session)
  if (!api) {
    return undefined
  }
  const frame = params.frame
  const pageUrl = guest.getURL()
  if (
    !frame ||
    frame.detached ||
    params.pageURL !== pageUrl ||
    (!params.frameURL && frame !== guest.mainFrame)
  ) {
    return undefined
  }
  const frameUrl = frame.url
  if ((params.frameURL || pageUrl) !== frameUrl) {
    return undefined
  }
  const target = readContextMenuTarget(
    params,
    pageUrl,
    frame === guest.mainFrame ? 0 : frame.frameTreeNodeId
  )
  if (!target) {
    return undefined
  }
  const tabId = extensionTabIdForGuest(guest.session, guest.id)
  if (tabId === -1) {
    return undefined
  }
  const groups = api.contextMenus(tabId, target)
  if (!groups.length) {
    return undefined
  }
  const id = randomUUID()
  const actions: (() => void)[] = []
  const rows = groups.map((group): BrowserExtensionGuestMenuRow => {
    const project = (row: (typeof group.rows)[number]): BrowserExtensionGuestMenuRow => {
      const children = row.children.map(project)
      const command =
        row.type !== 'separator' && !children.length && row.enabled
          ? actions.push(() => group.click(row)) - 1
          : undefined
      return {
        title: row.title,
        type: row.type,
        checked: row.checked,
        enabled: row.enabled,
        children,
        command
      }
    }
    return {
      title: `Extension: ${group.name}`,
      type: 'normal',
      checked: false,
      enabled: true,
      children: group.rows.map(project)
    }
  })
  menus.set(host, {
    guest,
    id,
    actions,
    expires: Date.now() + 30_000,
    valid: () =>
      !guest.isDestroyed() &&
      !frame.detached &&
      frame.url === frameUrl &&
      extensionTabIdForGuest(guest.session, guest.id) === tabId &&
      guest.getURL() === pageUrl
  })
  return { id, rows }
}

export function invokeExtensionGuestMenu(
  host: Electron.WebContents,
  guest: Electron.WebContents,
  id: string,
  command: number
): boolean {
  const menu = menus.get(host)
  if (!menu || menu.guest !== guest || menu.id !== id) {
    return false
  }
  menus.delete(host)
  const action = menu.actions[command]
  if (menu.expires < Date.now() || !menu.valid() || !action) {
    return false
  }
  action()
  return true
}

export function routeExtensionGuestShortcut(
  host: Electron.WebContents,
  guest: Electron.WebContents,
  browserPageId: string,
  input: Electron.Input,
  keybindings: KeybindingOverrides | undefined
): boolean {
  if (
    input.isAutoRepeat ||
    input.isComposing ||
    input.key === 'Dead' ||
    input.key === 'Process' ||
    (!input.control && !input.meta && !input.alt && !input.code.startsWith('Media')) ||
    guest.hostWebContents !== host ||
    !isTrustedBrowserRenderer(host)
  ) {
    return false
  }
  const owner = browserExtensionOwnerForSession(guest.session)
  const api = owner?.profile.apiForRuntime(guest.session)
  if (
    !owner ||
    !api ||
    !guest.isFocused() ||
    KEYBINDING_DEFINITIONS.some(({ id }) =>
      keybindingMatchesAction(id, input, 'darwin', keybindings)
    )
  ) {
    return false
  }
  const tabId = extensionTabIdForGuest(guest.session, guest.id)
  if (tabId === -1) {
    return false
  }
  const result = api.command(tabId, input)
  if (result?.kind === 'popup') {
    const window = BrowserWindow.fromWebContents(host)
    const isTargetCurrent = () =>
      window !== null &&
      !window.isDestroyed() &&
      window.isVisible() &&
      !window.isMinimized() &&
      window.isFocused() &&
      getActiveExtensionPageId(host) === browserPageId &&
      owner.isCurrent()
    if (!isTargetCurrent()) {
      return false
    }
    const surface = grantBrowserExtensionSurface({
      host,
      page: guest,
      extension: result.extension,
      url: result.url,
      partition: owner.partition,
      isTargetCurrent
    })
    host.send(BROWSER_EXTENSION_SURFACE_REQUESTED_CHANNEL, {
      browserPageId,
      name: result.extension.name,
      kind: 'popup',
      surface
    } satisfies BrowserExtensionSurfaceRequestEvent)
  }
  return result !== undefined
}
