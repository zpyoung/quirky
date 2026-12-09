import { useEffect } from 'react'
import { getShortcutPlatform } from '@/hooks/useShortcutLabel'
import { useAppStore } from '@/store'
import { keybindingMatchesAction } from '../../../../../shared/keybindings'
import {
  browserGuestToolKeyFromEvent,
  type BrowserGrabActionShortcutArgs
} from '../../../../../shared/browser-grab-types'
import type { BrowserAnnotatePaletteController } from './use-browser-annotate-palette'
import { browserChromeShortcutOwnsEvent } from '../describe-page/browser-overlay-shortcut-target'
import type { BrowserChromeShortcutScope, GrabIntent } from '../describe-page/browser-page-types'
import { isEditableKeyboardTarget } from '../host-guest/browser-keyboard'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/app-keyboard-router'
import type { BrowserGuestToolsTransport } from './browser-guest-tools-transport'

/** The grab/annotate chords and the C/S picks, for any surface that hosts the element picker. */
export function useBrowserGrabShortcuts({
  enabled = true,
  transport,
  browserTabId,
  workspaceId,
  chromeShortcutScope,
  markupIsActive,
  toolsDisabled = false,
  startGrabIntent,
  handleGrabActionShortcut,
  grabIsInteractive,
  palette,
  handleSelectionKey
}: {
  enabled?: boolean
  transport: Pick<BrowserGuestToolsTransport, 'onGrabModeToggle' | 'onGrabActionShortcut'>
  browserTabId: string
  workspaceId: string
  chromeShortcutScope: BrowserChromeShortcutScope
  markupIsActive: boolean
  toolsDisabled?: boolean
  startGrabIntent: (intent: GrabIntent) => void
  handleGrabActionShortcut: (key: 'c' | 's') => void
  grabIsInteractive: boolean
  palette?: BrowserAnnotatePaletteController
  handleSelectionKey?: (key: BrowserGrabActionShortcutArgs['key'] | 'copy') => boolean
}): void {
  const keybindings = useAppStore((state) => state.keybindings)

  // Why: Cmd+C is repurposed as the grab-mode gesture; native text copy in the guest is handled by Chromium and never reaches here.
  useEffect(() => {
    if (!enabled || chromeShortcutScope === 'inactive') {
      return
    }
    const shortcutPlatform = getShortcutPlatform()
    const handleKeyDown = (e: KeyboardEvent): void => {
      // Why: don't intercept in editable targets so native Cmd+C still copies in inputs/contentEditable.
      if (isEditableKeyboardTarget(e.target)) {
        return
      }
      const intent: GrabIntent | null = keybindingMatchesAction(
        'browser.grabElement',
        e,
        shortcutPlatform,
        keybindings
      )
        ? 'copy'
        : keybindingMatchesAction('browser.annotateElement', e, shortcutPlatform, keybindings)
          ? 'annotate'
          : null
      if (
        intent === null ||
        // A pane already acted on the key, e.g. a streamed page forwarding Cmd+C as a remote copy.
        e.defaultPrevented ||
        // Why: startGrabIntent toggles, so a held chord would flicker the picker on and off.
        e.repeat ||
        // Why: don't start the in-guest picker behind an open markup overlay (matches the disabled toolbar buttons).
        markupIsActive ||
        (toolsDisabled && !grabIsInteractive) ||
        !browserChromeShortcutOwnsEvent(chromeShortcutScope, e, workspaceId) ||
        // Why: a live selection means copy; selecting in the floating panel or a sidebar keeps scope.
        (intent === 'copy' && window.getSelection()?.isCollapsed === false)
      ) {
        return
      }
      e.preventDefault()
      startGrabIntent(intent)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    chromeShortcutScope,
    enabled,
    grabIsInteractive,
    keybindings,
    markupIsActive,
    startGrabIntent,
    toolsDisabled,
    workspaceId
  ])

  // Why: a focused guest keeps its key events; main forwards the grab/annotate chords back with their intent.
  useEffect(() => {
    if (!enabled) {
      return
    }
    return transport.onGrabModeToggle((tabId, intent) => {
      // Why: a guest can hold keyboard focus under the markup overlay, whose toolbar disables both tools.
      if (tabId === browserTabId && !markupIsActive && (!toolsDisabled || grabIsInteractive)) {
        startGrabIntent(intent)
      }
    })
  }, [
    browserTabId,
    enabled,
    grabIsInteractive,
    markupIsActive,
    startGrabIntent,
    toolsDisabled,
    transport
  ])

  useEffect(() => {
    if (!enabled || (!grabIsInteractive && !palette?.activeTool)) {
      return
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === 'Alt') {
        palette?.setSeeThrough(false)
      }
    }
    const resetAlt = () => palette?.setSeeThrough(false)
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        isEditableKeyboardTarget(e.target) ||
        !browserChromeShortcutOwnsEvent(chromeShortcutScope, e, workspaceId)
      ) {
        return
      }
      if (e.key === 'Alt' && palette?.activeTool && palette.activeTool !== 'draw') {
        palette.setSeeThrough(true)
        return
      }
      const key = browserGuestToolKeyFromEvent(e)
      const inControl =
        e.target instanceof Element &&
        e.target.closest(
          '[data-browser-palette-grip], [role="menu"], [role="dialog"], [role="listbox"], [data-slot="annotation-edit"]'
        )
      if (e.repeat) {
        if (
          grabIsInteractive &&
          handleSelectionKey &&
          !inControl &&
          e.key.startsWith('Arrow') &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.shiftKey
        ) {
          e.preventDefault()
          e.stopPropagation()
        }
        return
      }
      let handled = false
      if (
        grabIsInteractive &&
        e.metaKey &&
        !e.ctrlKey &&
        !e.shiftKey &&
        !e.altKey &&
        window.getSelection()?.isCollapsed !== false &&
        (key === 'c' || key === 'x')
      ) {
        handled = handleSelectionKey?.(key === 'c' ? 'copy' : 'cut') ?? false
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        if (e.key === 'Escape' && palette?.activeTool && !inControl) {
          palette.close()
          handled = true
        } else if (palette?.activeTool && (key === 'a' || key === 'g' || key === 'd')) {
          palette.select(key === 'a' ? 'annotate' : key === 'g' ? 'copy' : 'draw')
          handled = true
        } else if (grabIsInteractive && !inControl && e.key.startsWith('Arrow')) {
          const direction = e.key.slice(5).toLowerCase()
          if (
            direction === 'up' ||
            direction === 'down' ||
            direction === 'left' ||
            direction === 'right'
          ) {
            handled = handleSelectionKey?.(direction) ?? false
          }
        } else if (grabIsInteractive && (key === 'c' || key === 's')) {
          handleGrabActionShortcut(key)
          handled = true
        }
      }
      if (handled) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    addAppKeyListener('keydown', handleKeyDown)
    addAppKeyListener('keyup', onKeyUp)
    window.addEventListener('blur', resetAlt)
    return () => {
      removeAppKeyListener('keydown', handleKeyDown)
      removeAppKeyListener('keyup', onKeyUp)
      window.removeEventListener('blur', resetAlt)
    }
  }, [
    chromeShortcutScope,
    enabled,
    grabIsInteractive,
    handleGrabActionShortcut,
    handleSelectionKey,
    palette,
    workspaceId
  ])

  useEffect(() => {
    if (!enabled || (!grabIsInteractive && !palette?.activeTool)) {
      return
    }
    return transport.onGrabActionShortcut(({ browserPageId, key }) => {
      if (browserPageId !== browserTabId) {
        return
      }
      if (key === 'alt-down' || key === 'alt-up') {
        palette?.setSeeThrough(key === 'alt-down')
      } else if (key === 'a' || key === 'g' || key === 'd') {
        if (palette?.activeTool) {
          palette.select(key === 'a' ? 'annotate' : key === 'g' ? 'copy' : 'draw')
        }
      } else if (key === 'c' || key === 's') {
        handleGrabActionShortcut(key)
      } else {
        handleSelectionKey?.(key)
      }
    })
  }, [
    browserTabId,
    enabled,
    grabIsInteractive,
    handleGrabActionShortcut,
    handleSelectionKey,
    palette,
    transport
  ])
}
