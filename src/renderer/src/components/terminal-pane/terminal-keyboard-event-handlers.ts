import { keybindingMatchesAction, type KeybindingPlatform } from '../../../../shared/keybindings'
import type { KeyboardHandlersDeps } from './terminal-keyboard-dependencies'
import type { createTerminalKeyboardRuntime } from './terminal-keyboard-runtime'
import { normalizeSelectedTextForFileSearch } from '@/lib/file-search-selection'
import { handleEmptyFloatingWorkspacePanelCloseShortcut } from '@/lib/floating-workspace-terminal-actions'
import { useAppStore } from '@/store'
import { hasPendingTerminalImeComposition } from './terminal-ime-composition-route'
import { keyboardEventBelongsToScope } from './terminal-keyboard-scope'
import {
  isEditableTarget,
  matchFileSearchShortcut,
  matchSearchNavigate,
  runTerminalSearchNavigation
} from './terminal-keyboard-shortcut-matching'
import { dispatchTerminalShortcutAction } from './terminal-keyboard-action-dispatch'
import { getLayoutCharacterForCode } from '@/lib/keyboard-layout/layout-base-character'
import { createTerminalKeyboardReleaseHandlers } from './terminal-keyboard-release-handlers'
import { synchronizeTerminalKeyboardPane } from './terminal-keyboard-pane-resolution'
import { isInsideNativeChatCover } from './native-chat-covered-pane'

type Runtime = ReturnType<typeof createTerminalKeyboardRuntime>
type EventContext = KeyboardHandlersDeps & {
  isMac: boolean
  shortcutPlatform: KeybindingPlatform
  resolveShortcutEvent: Runtime['resolveShortcutEvent']
  createCapturedInputSender: Runtime['createCapturedInputSender']
  getKeyboardSplitTelemetrySource: () => 'contextual_tour' | 'keyboard'
  nativeOnlyShortcutTracker: Runtime['nativeOnlyShortcutTracker']
  optionKeyLocations: Runtime['optionKeyLocations']
  optionKittyReleases: Runtime['optionKittyReleases']
  deferredNewlineSender: Runtime['deferredNewlineSender']
  deferredChordSender: Runtime['deferredChordSender']
}

export function createTerminalKeyboardEventHandlers(context: EventContext) {
  const {
    tabId,
    worktreeId,
    isMac,
    shortcutPlatform,
    keyboardScopeRef,
    managerRef,
    paneTransportsRef,
    paneCwdRef,
    fallbackCwd,
    expandedPaneIdRef,
    setExpandedPane,
    restoreExpandedLayout,
    refreshPaneSizes,
    persistLayoutSnapshot,
    toggleExpandPane,
    setSearchOpen,
    focusSearchInput,
    onSearchSelectedText,
    onRequestClosePane,
    onClearPaneScrollback,
    onSetTitle,
    onClearPaneTitle,
    searchOpenRef,
    searchStateRef,
    paneKittyKeyboardModesRef,
    keybindings,
    terminalShortcutPolicy,
    resolveShortcutEvent,
    createCapturedInputSender,
    nativeOnlyShortcutTracker,
    optionKittyReleases,
    deferredNewlineSender,
    deferredChordSender,
    getKeyboardSplitTelemetrySource
  } = context

  const onKeyDown = (e: KeyboardEvent): void => {
    // Why: replace stale state only for this physical key so rollover cannot
    // disarm a still-held native-only chord before its Kitty keyup arrives.
    nativeOnlyShortcutTracker.prepareKeyDown(e)

    const manager = managerRef.current
    if (!manager) {
      return
    }
    const keyboardScope = keyboardScopeRef.current
    if (keyboardScope && !keyboardEventBelongsToScope(e, keyboardScope)) {
      return
    }

    // The browser's focused xterm helper is the input owner. A split can retain
    // a stale manager activePaneId after focus moved, so repair it before any
    // shortcut policy reads pane-scoped host/agent state.
    const keyboardPane = synchronizeTerminalKeyboardPane(manager, e.target)
    if (
      e.key === 'Enter' &&
      e.keyCode === 13 &&
      !e.isComposing &&
      deferredNewlineSender.absorbRedispatchedEnter(e)
    ) {
      // Chromium can drop the modifier when re-dispatching the committing Enter.
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }

    const terminalPaneForImeShortcut = keyboardPane
    const hasPendingImeComposition = hasPendingTerminalImeComposition(
      terminalPaneForImeShortcut?.terminal.element
    )

    if (matchFileSearchShortcut(e, shortcutPlatform, keybindings, terminalShortcutPolicy)) {
      const pane = keyboardPane
      const selectedText = normalizeSelectedTextForFileSearch(pane?.terminal.getSelection())
      if (selectedText) {
        e.preventDefault()
        e.stopImmediatePropagation()
        onSearchSelectedText(selectedText)
        return
      }
    }

    // Cmd+G / Cmd+Shift+G navigates terminal search matches even when focus
    // is inside the search input itself, so this check must run before the
    // editable-target guard would otherwise bypass all terminal shortcuts.
    // App owners run before this listener; source control's Cmd+Shift+G stands down while terminal search is open.
    const direction = matchSearchNavigate(e, isMac, searchOpenRef.current, searchStateRef.current)
    if (direction !== null) {
      if (e.repeat) {
        return
      }
      e.preventDefault()
      e.stopImmediatePropagation()
      const pane = keyboardPane
      if (!pane) {
        return
      }
      runTerminalSearchNavigation(pane, direction, searchStateRef.current)
      pane.terminal.focus()
      return
    }

    if (isEditableTarget(e.target)) {
      if (
        searchOpenRef.current &&
        e.target instanceof HTMLElement &&
        e.target.closest('[data-terminal-search-root]') &&
        resolveShortcutEvent(e)?.type === 'toggleSearch'
      ) {
        e.preventDefault()
        e.stopImmediatePropagation()
        if (!e.repeat) {
          focusSearchInput()
        }
      }
      return
    }

    if (
      handleEmptyFloatingWorkspacePanelCloseShortcut(
        useAppStore.getState(),
        e,
        shortcutPlatform,
        keybindings
      )
    ) {
      return
    }

    const shortcutEvent = {
      key: e.key,
      code: e.code,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      repeat: e.repeat,
      isComposing: e.isComposing || hasPendingImeComposition,
      keyCode: e.keyCode,
      getModifierState: (key: string) => e.getModifierState(key)
    }
    const action = resolveShortcutEvent(shortcutEvent)
    if (!action) {
      return
    }
    // The chat covering this pane owns find, on whatever chord it is bound to, and its own
    // selection; the hidden terminal buffer is not what the user sees.
    if (
      isInsideNativeChatCover(e.target) &&
      (action.type === 'toggleSearch' ||
        action.type === 'selectAll' ||
        action.type === 'copySelection' ||
        keybindingMatchesAction('chat.find', e, shortcutPlatform, keybindings))
    ) {
      return
    }

    if (action.type === 'switchInputSource') {
      // Why: the OS must receive its default action, while xterm must receive
      // none of the keydown, keypress, or keyup sequence.
      nativeOnlyShortcutTracker.armKeyDown(e)
      e.stopImmediatePropagation()
      return
    }

    if (action.type === 'trackNativeOptionDeadKey') {
      optionKittyReleases.armNativeDeadKey(e)
      return
    }

    if (action.type === 'sendInput') {
      e.preventDefault()
      e.stopImmediatePropagation()
      const pane = keyboardPane
      if (!pane) {
        return
      }
      const sendResolvedInput = createCapturedInputSender(pane, action.data)
      if (action.consumeOptionKeyUp) {
        optionKittyReleases.armNativeDeadKey(e)
      } else if (action.optionKittyRelease) {
        optionKittyReleases.arm(
          e,
          action.optionKittyRelease,
          sendResolvedInput,
          () => paneKittyKeyboardModesRef?.current.get(pane.id)?.flags ?? 0,
          getLayoutCharacterForCode
        )
      }
      if ((e.isComposing || hasPendingImeComposition) && e.key === 'Enter') {
        deferredNewlineSender.defer(e, pane.terminal.element, sendResolvedInput)
        return
      }
      // Why: the held copy already sends a chord the IME replays on commit, even while xterm is still finalizing (#17616).
      if (deferredChordSender.absorbReplay(e)) {
        return
      }
      // Why: the composed glyph reaches the pty from the composition session-end handler, which
      // runs after this keydown. Sending now puts a cursor chord ahead of the text it was typed
      // after — `가나다` then Cmd+Left leaves `다가나` (#12871). Enter is handled above, where a
      // fallback timer is right because a newline arriving late still arrives; a chord arriving
      // mid-preedit is the corruption itself, so this one waits on the composition rather than a
      // deadline. The sender owns the wait so blur and teardown can drop it.
      if (e.isComposing || hasPendingImeComposition) {
        deferredChordSender.defer(e, pane.terminal.element, sendResolvedInput)
        return
      }
      sendResolvedInput()
      return
    }

    dispatchTerminalShortcutAction(action, e, manager, {
      tabId,
      worktreeId,
      fallbackCwd,
      expandedPaneIdRef,
      setExpandedPane,
      restoreExpandedLayout,
      refreshPaneSizes,
      persistLayoutSnapshot,
      toggleExpandPane,
      setSearchOpen,
      focusSearchInput,
      searchOpenRef,
      onRequestClosePane,
      onClearPaneScrollback,
      onSetTitle,
      onClearPaneTitle,
      paneTransportsRef,
      paneCwdRef,
      managerRef,
      getKeyboardSplitTelemetrySource,
      armNativeOnlyShortcut: (event) => nativeOnlyShortcutTracker.armKeyDown(event)
    })
  }

  const { onKeyUp, onNativeOnlyShortcutCompanion, onNativeOnlyBeforeInput, onNativeOnlyBlur } =
    createTerminalKeyboardReleaseHandlers(context)

  return {
    onKeyDown,
    onKeyUp,
    onNativeOnlyShortcutCompanion,
    onNativeOnlyBeforeInput,
    onNativeOnlyBlur
  }
}
