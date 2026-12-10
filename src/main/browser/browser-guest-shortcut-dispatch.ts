import {
  resolveWindowShortcutAction,
  type WindowShortcutInput
} from '../../shared/window-shortcut-policy'
import { keybindingMatchesAction, type KeybindingOverrides } from '../../shared/keybindings'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import type { BrowserPageZoomDirection } from '../../shared/browser-page-zoom'
import type { BrowserFindTarget } from '../../shared/browser-find-source'
import type { BrowserPageTabShortcut } from '../../shared/browser-page-command-target'
import type { ResolveRenderer } from './browser-guest-renderer-target'
import { matchesGuestTabShortcut } from './browser-guest-tab-shortcut'

export type ShouldForwardDictationShortcut = () => boolean
export type IsMobileEmulatorEnabled = () => boolean
export type GuestShortcutInput = WindowShortcutInput & {
  isAutoRepeat?: boolean
  isComposing?: boolean
}

const imeOwnsKey = (input: GuestShortcutInput): boolean =>
  Boolean(input.isComposing) || input.key === 'Process' || input.key === 'Dead'

export type GuestShortcutForwardContext = {
  browserTabId: string
  resolveRenderer: ResolveRenderer
  shouldForwardDictationShortcut?: ShouldForwardDictationShortcut
  isMobileEmulatorEnabled?: IsMobileEmulatorEnabled
  getKeybindings?: () => KeybindingOverrides | undefined
  resolveWorktreeId?: (browserTabId: string) => string | null
  resolveWorkspaceId?: (browserTabId: string) => string | null
  forwardBrowserPageZoom: (event: Electron.Event, direction: BrowserPageZoomDirection) => void
  /** False for a document preview: it has no address bar, history, find or page zoom, so those chords stay with the document. */
  browserPage?: boolean
}

export function forwardGuestShortcutInput(
  ctx: GuestShortcutForwardContext,
  event: Electron.Event,
  input: GuestShortcutInput,
  action = resolveWindowShortcutAction(input, process.platform, ctx.getKeybindings?.())
): boolean {
  const {
    browserTabId,
    resolveRenderer,
    shouldForwardDictationShortcut,
    isMobileEmulatorEnabled,
    getKeybindings,
    resolveWorktreeId,
    resolveWorkspaceId,
    forwardBrowserPageZoom
  } = ctx
  const page = ctx.browserPage !== false
  const keybindings = getKeybindings?.()
  const isFloatingGuest = resolveWorktreeId?.(browserTabId) === FLOATING_TERMINAL_WORKTREE_ID
  const splitRight =
    page &&
    !isFloatingGuest &&
    keybindingMatchesAction('tab.newBrowserSplitRight', input, process.platform, keybindings)
  // An IME composition keeps the key, as in the main window.
  const forwardsDictation =
    action?.type === 'dictationKeyDown' &&
    !imeOwnsKey(input) &&
    shouldForwardDictationShortcut?.() === true
  if (action?.type === 'zoom') {
    if (!page) {
      return false
    }
    // Why: focused guest key events never reach the renderer-owned webview ref that applies Quirky's page zoom.
    forwardBrowserPageZoom(event, action.direction)
    return true
  }
  if (input.isAutoRepeat) {
    if (
      forwardsDictation ||
      action?.type === 'deleteCurrentWorkspace' ||
      action?.type === 'toggleLeftSidebar' ||
      splitRight ||
      // Why: Quirky claims a held tab chord on every repeat but acts once, so repeats never reach the page.
      matchesGuestTabShortcut(
        input,
        process.platform,
        keybindings,
        isMobileEmulatorEnabled?.() ?? true
      )
    ) {
      event.preventDefault()
      return true
    }
    return false
  }
  if (action?.type === 'worktreeHistoryNavigate') {
    // Why: preventDefault unconditionally so the guest never handles Cmd+Alt+Arrow itself, even when the renderer can't be resolved.
    event.preventDefault()
    const renderer = resolveRenderer(browserTabId)
    renderer?.send('ui:worktreeHistoryNavigate', action.direction)
    return true
  }

  if (action?.type === 'toggleFloatingTerminal') {
    event.preventDefault()
    const renderer = resolveRenderer(browserTabId)
    renderer?.send('ui:toggleFloatingTerminal')
    return true
  }

  if (keybindingMatchesAction('tab.previousRecent', input, process.platform, keybindings)) {
    event.preventDefault()
    const renderer = resolveRenderer(browserTabId)
    renderer?.send('ui:switchRecentTab')
    return true
  }

  const renderer = resolveRenderer(browserTabId)
  if (!renderer) {
    return false
  }
  if (
    page &&
    keybindingMatchesAction('browser.focusAddressBar', input, process.platform, keybindings)
  ) {
    // Why: the address bar lives in renderer chrome, not the guest page; forward so the pane owning it can focus its input.
    if (typeof renderer.focus === 'function') {
      renderer.focus()
    }
    renderer.send('ui:focusBrowserAddressBar', { browserPageId: browserTabId })
  } else if (
    page &&
    keybindingMatchesAction('browser.showHistory', input, process.platform, keybindings)
  ) {
    renderer.send('ui:showBrowserHistory', { browserPageId: browserTabId })
  } else if (
    page &&
    keybindingMatchesAction('browser.hardReload', input, process.platform, keybindings)
  ) {
    // Why: forward hard reload so reloadIgnoringCache() runs on the renderer's parked-webview ref that owns the guest surface.
    renderer.send('ui:hardReloadBrowserPage', { browserPageId: browserTabId })
  } else if (
    page &&
    keybindingMatchesAction('browser.reload', input, process.platform, keybindings)
  ) {
    // Why: forward soft reload so the renderer's reload() hits the parked-webview eviction the guest's built-in shortcut skips.
    renderer.send('ui:reloadBrowserPage', { browserPageId: browserTabId })
  } else if (
    page &&
    keybindingMatchesAction('browser.find', input, process.platform, keybindings)
  ) {
    // Why: active browser splits share one renderer; preserve the registered guest owner so only
    // its Find bar opens. A client-hosted guest has no registered workspace, and dropping the
    // chord there both suppressed it in the guest and delivered nothing.
    const browserWorkspaceId = resolveWorkspaceId?.(browserTabId) || undefined
    const target: BrowserFindTarget = { browserPageId: browserTabId, browserWorkspaceId }
    renderer.send('ui:findInBrowserPage', target)
  } else if (
    // Why: client-hosted guests register no workspace and their pane has no annotate listener, so leave the chord to the page.
    page &&
    resolveWorkspaceId?.(browserTabId) &&
    keybindingMatchesAction('browser.annotateElement', input, process.platform, keybindings)
  ) {
    renderer.send('browser:grabModeToggle', browserTabId, 'annotate')
  } else if (
    page &&
    keybindingMatchesAction('browser.back', input, process.platform, keybindings)
  ) {
    // Why: macOS Logitech side-button remaps arrive as history keystrokes, not mouse events; forward so the renderer can goBack().
    renderer.send('ui:browserHistoryNavigate', { browserPageId: browserTabId, direction: 'back' })
  } else if (
    page &&
    keybindingMatchesAction('browser.forward', input, process.platform, keybindings)
  ) {
    // Why: same as browser.back; the focused guest cannot call the renderer-owned webview's goForward() directly.
    renderer.send('ui:browserHistoryNavigate', {
      browserPageId: browserTabId,
      direction: 'forward'
    })
  } else if (keybindingMatchesAction('tab.close', input, process.platform, keybindings)) {
    if (isFloatingGuest) {
      renderer.send('ui:closeFloatingItem', { sourceId: browserTabId })
    } else if (!page) {
      renderer.send('ui:closeActiveTab')
    } else {
      // Why: carry the guest's page id — activeTabType/activeBrowserTabId can be stale in split
      // layouts (guest focus doesn't reach the group's focus-capture), silently dropping the close.
      renderer.send('ui:closeActiveTab', { sourceId: browserTabId })
    }
  } else if (action?.type === 'toggleLeftSidebar') {
    // Why: Quirky takes Mod+B over page shortcuts, as it does in terminals and editors.
    renderer.send('ui:toggleLeftSidebar')
  } else if (action?.type === 'toggleWorktreePalette') {
    renderer.send('ui:toggleWorktreePalette')
  } else if (action?.type === 'openQuickOpen') {
    renderer.send('ui:openQuickOpen')
  } else if (action?.type === 'toggleQuickCommandsMenu') {
    renderer.send('ui:toggleQuickCommandsMenu')
  } else if (action?.type === 'openNewWorkspace') {
    renderer.send('ui:openNewWorkspace')
  } else if (action?.type === 'deleteCurrentWorkspace') {
    renderer.send('ui:deleteCurrentWorkspace')
  } else if (action?.type === 'openWorkspaceBoard') {
    renderer.send('ui:openWorkspaceBoard')
  } else if (action?.type === 'openTasks') {
    renderer.send('ui:openTasks')
  } else if (action?.type === 'toggleAgentDashboard') {
    renderer.send('ui:toggleAgentDashboard')
  } else if (action?.type === 'openSettings') {
    renderer.send('ui:openSettings')
  } else if (action?.type === 'forceReload') {
    renderer.reloadIgnoringCache()
  } else if (action?.type === 'jumpToWorktreeIndex') {
    if (isFloatingGuest) {
      renderer.send('ui:selectFloatingIndex', { index: action.index })
    } else {
      renderer.send('ui:jumpToWorktreeIndex', action.index)
    }
  } else if (action?.type === 'jumpToTabIndex') {
    if (isFloatingGuest) {
      renderer.send('ui:selectFloatingIndex', { index: action.index })
    } else {
      renderer.send('ui:jumpToTabIndex', action.index)
    }
  } else if (action?.type === 'dictationKeyDown') {
    if (!forwardsDictation) {
      return false
    }
    renderer.send('ui:dictationKeyDown')
  } else if (splitRight) {
    renderer.send('ui:newBrowserTabSplitRight', browserTabId)
  } else if (
    matchesGuestTabShortcut(
      input,
      process.platform,
      keybindings,
      isMobileEmulatorEnabled?.() ?? true
    )
  ) {
    // Why: replay into the renderer's own tab-shortcut handler so a page answers tab chords exactly as the rest of Quirky does.
    const { key, code, alt, meta, control, shift, doubleTapModifier } = input
    const shortcut: BrowserPageTabShortcut = {
      key,
      code,
      alt,
      meta,
      control,
      shift,
      doubleTapModifier
    }
    renderer.send('ui:browserPageTabShortcut', shortcut)
  } else {
    return false
  }
  // Why: preventDefault stops the guest page from also processing the chord (e.g. Cmd+T opening a browser-internal new-tab page).
  event.preventDefault()
  return true
}
