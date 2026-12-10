import type { WebContents } from 'electron'
import type {
  BrowserContextMenuPress,
  BrowserContextMenuTarget
} from '../../shared/browser-guest-events'
import { normalizeBrowserNavigationUrl, redactKagiSessionToken } from '../../shared/browser-url'
import { getActiveRpcCaller } from '../runtime/rpc/rpc-active-caller'
import { isAgentRpcCaller, type RpcCallerIdentity } from '../runtime/rpc/rpc-caller-identity'
import { readContextMenuSpelling } from '../window/editable-context-menu'
import { isAgentInjectingInput } from './agent-input-injection'
import { BrowserError } from './browser-error'
import { readGuestNavigationState } from './browser-guest-navigation-state'

const INJECTED_PRESS_WINDOW_MS = 1_000
// Four fields can each expand sixfold in JSON without hitting the 4 MiB transport cap.
const MAX_MENU_FIELD_CHARS = 128 * 1024
const MAX_MENU_WORD_CHARS = 512

type MenuRecipient = Pick<BrowserContextMenuPress, 'subscriptionId' | 'requestId'>
type InjectedPress = {
  at: number
  recipient?: MenuRecipient
  caller: RpcCallerIdentity | undefined
}

export type PresentedGuestContextMenu = {
  requestId: string
  documentUrl: string
  caller: RpcCallerIdentity | undefined
  target: BrowserContextMenuTarget
  imageUrl: string | null
  frame: Electron.WebFrameMain | null
  frameUrl: string
}

const pendingPresses = new WeakMap<WebContents, InjectedPress>()
const pressByEvent = new WeakMap<Electron.ContextMenuParams, InjectedPress | null>()
const presentedMenus = new WeakMap<WebContents, PresentedGuestContextMenu>()

export function forgetGuestContextMenus(guest: WebContents): void {
  pendingPresses.delete(guest)
  presentedMenus.delete(guest)
}

export function noteInjectedRightPress(guest: WebContents, recipient?: MenuRecipient): () => void {
  const caller = getActiveRpcCaller()
  const press = {
    at: performance.now(),
    recipient: caller && isAgentRpcCaller(caller) ? undefined : recipient,
    caller
  }
  pendingPresses.set(guest, press)
  presentedMenus.delete(guest)
  return () => {
    if (pendingPresses.get(guest) === press) {
      pendingPresses.delete(guest)
    }
  }
}

function injectedPressFor(
  guest: WebContents,
  params: Electron.ContextMenuParams
): InjectedPress | null {
  const existing = pressByEvent.get(params)
  if (existing !== undefined) {
    return existing
  }
  const pending = pendingPresses.get(guest)
  // A menu key does not belong to an earlier pointer press the page canceled.
  const press =
    pending &&
    params.menuSourceType !== 'keyboard' &&
    performance.now() - pending.at < INJECTED_PRESS_WINDOW_MS
      ? pending
      : null
  if (press) {
    pendingPresses.delete(guest)
  }
  pressByEvent.set(params, press)
  return press
}

export function isInjectedGuestContextMenu(
  guest: WebContents,
  params: Electron.ContextMenuParams
): boolean {
  return injectedPressFor(guest, params) !== null || isAgentInjectingInput(guest)
}

export function readGuestContextMenuTarget(
  guest: WebContents,
  params: Electron.ContextMenuParams
): BrowserContextMenuTarget {
  const password = params.formControlType === 'input-password'
  return {
    x: params.x,
    y: params.y,
    pageUrl: redactKagiSessionToken(guest.getURL()),
    linkUrl: params.linkURL ? normalizeBrowserNavigationUrl(params.linkURL) : null,
    selectionText: password ? '' : (params.selectionText ?? ''),
    ...readGuestNavigationState(guest),
    editable: params.isEditable
      ? {
          canUndo: params.editFlags.canUndo,
          canRedo: params.editFlags.canRedo,
          canCut: !password && params.editFlags.canCut,
          canCopy: !password && params.editFlags.canCopy,
          canPaste: params.editFlags.canPaste,
          canSelectAll: params.editFlags.canSelectAll,
          spelling: readContextMenuSpelling(params)
        }
      : null,
    image:
      params.mediaType === 'image' && params.srcURL
        ? { url: params.srcURL, canCopy: params.hasImageContents }
        : null
  }
}

function boundedMenu(target: BrowserContextMenuTarget): BrowserContextMenuTarget {
  const { editable, image, linkUrl, pageUrl, selectionText } = target
  return {
    ...target,
    pageUrl: pageUrl.length <= MAX_MENU_FIELD_CHARS ? pageUrl : '',
    linkUrl:
      linkUrl && linkUrl.length <= MAX_MENU_FIELD_CHARS ? redactKagiSessionToken(linkUrl) : null,
    selectionText: selectionText.length <= MAX_MENU_FIELD_CHARS ? selectionText : '',
    image:
      image && image.url.length <= MAX_MENU_FIELD_CHARS
        ? { ...image, url: redactKagiSessionToken(image.url) }
        : null,
    editable: editable && {
      ...editable,
      spelling: {
        suggestions: editable.spelling.suggestions.filter(
          (word) => word.length <= MAX_MENU_WORD_CHARS
        ),
        misspelledWord:
          editable.spelling.misspelledWord.length <= MAX_MENU_WORD_CHARS
            ? editable.spelling.misspelledWord
            : ''
      }
    }
  }
}

export function watchInjectedGuestContextMenus(
  guest: WebContents,
  onMenu: (
    recipient: MenuRecipient,
    menu: BrowserContextMenuTarget,
    pairedDeviceId?: string
  ) => void
): () => void {
  const clearMenu = (): void => forgetGuestContextMenus(guest)
  const onNavigation = (
    details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (details.isMainFrame) {
      clearMenu()
      return
    }
    const navigatingFrame = details.frame
    if (!navigatingFrame) {
      return
    }
    for (
      let frame = presentedMenus.get(guest)?.frame;
      frame && !frame.isDestroyed();
      frame = frame.parent
    ) {
      if (frame.frameTreeNodeId === navigatingFrame.frameTreeNodeId) {
        presentedMenus.delete(guest)
        return
      }
    }
  }
  const onMenuEvent = (_event: Electron.Event, params: Electron.ContextMenuParams): void => {
    presentedMenus.delete(guest)
    const press = injectedPressFor(guest, params)
    if (!press?.recipient) {
      return
    }
    const target = readGuestContextMenuTarget(guest, params)
    const menu = boundedMenu(target)
    const frame = params.frame ?? null
    presentedMenus.set(guest, {
      requestId: press.recipient.requestId,
      documentUrl: guest.getURL(),
      caller: press.caller,
      target: menu,
      imageUrl: menu.image ? (target.image?.url ?? null) : null,
      frame,
      frameUrl: frame?.url ?? ''
    })
    onMenu(
      press.recipient,
      menu,
      press.caller?.kind === 'paired-device' ? press.caller.deviceId : undefined
    )
  }
  guest.on('context-menu', onMenuEvent)
  guest.on('did-start-navigation', onNavigation)
  guest.on('render-process-gone', clearMenu)
  return () => {
    clearMenu()
    if (!guest.isDestroyed()) {
      guest.off('context-menu', onMenuEvent)
      guest.off('did-start-navigation', onNavigation)
      guest.off('render-process-gone', clearMenu)
    }
  }
}

export function requirePresentedGuestContextMenu(
  guest: WebContents,
  requestId: string
): PresentedGuestContextMenu {
  const menu = presentedMenus.get(guest)
  const caller = getActiveRpcCaller()
  if (
    !menu ||
    menu.requestId !== requestId ||
    guest.getURL() !== menu.documentUrl ||
    (menu.frame !== null &&
      (menu.frame.isDestroyed() || menu.frame.detached || menu.frame.url !== menu.frameUrl)) ||
    caller?.kind !== menu.caller?.kind ||
    (caller?.kind === 'paired-device' &&
      (menu.caller?.kind !== 'paired-device' || caller.deviceId !== menu.caller.deviceId))
  ) {
    throw new BrowserError('browser_error', 'This page menu is no longer open.')
  }
  return menu
}
