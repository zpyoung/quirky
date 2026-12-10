import { useEffect, useEffectEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { ShortcutRecorderButton } from '@/components/settings/ShortcutRecorderButton'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/app-keyboard-router'
import { hasVisibleOverlay } from '@/lib/visible-overlay'
import { getShortcutPlatform } from '@/lib/shortcut-platform'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import {
  findKeybindingActionsForBinding,
  getKeybindingConflictIdentity,
  keybindingFromInput,
  keybindingMatchesInput,
  type KeybindingInput
} from '../../../../shared/keybindings'
import type { DockToolId } from './dock-layout'
import { dockLayoutStore, useDockLayout } from './dock-layout-store'
import type { RailToolItem } from './rail-items'

export function RailToolShortcut({ item, close }: { item: RailToolItem; close: () => void }) {
  const layout = useDockLayout()
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const platform = getShortcutPlatform()
  const binding = layout.shortcuts.find(({ id }) => id === item.id)?.binding ?? null

  useEffect(() => {
    if (!recording) {
      return undefined
    }
    window.api.ui.setShortcutRecorderFocused(true)
    return () => window.api.ui.setShortcutRecorderFocused(false)
  }, [recording])

  function capture(id: DockToolId, input: KeybindingInput): void {
    const result = keybindingFromInput(input, platform)
    if (!result.ok || input.doubleTapModifier || (!input.meta && !input.control && !input.alt)) {
      setError(
        translate('appRail.shortcutModifier', 'Press a key with Command, Control, or Option.')
      )
      return
    }
    const identity = getKeybindingConflictIdentity(result.value, platform)
    if (
      findKeybindingActionsForBinding(result.value, platform, useAppStore.getState().keybindings)
        .length > 0 ||
      layout.shortcuts.some(
        (entry) =>
          entry.id !== id && getKeybindingConflictIdentity(entry.binding, platform) === identity
      )
    ) {
      setError(translate('appRail.shortcutConflict', 'That shortcut is already assigned.'))
      return
    }
    dockLayoutStore.dispatch({ type: 'shortcut', id, binding: result.value })
    setRecording(false)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          close()
        }
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {translate('appRail.shortcutTitle', '{{tool}} shortcut', { tool: item.label })}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'appRail.shortcutDescription',
              'Assign a shortcut to open or close this tool.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <ShortcutRecorderButton
            actionId={item.id}
            title={item.label}
            platform={platform}
            isDigitIndex={false}
            binding={binding}
            bindingIndex={0}
            bindingCount={binding ? 1 : 0}
            isAppendSlot={!binding}
            recording={recording}
            onStartRecording={() => setRecording(true)}
            onCancelRecording={() => setRecording(false)}
            onClearError={() => setError(null)}
            onCapture={capture}
          />
          {binding ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                dockLayoutStore.dispatch({ type: 'shortcut', id: item.id, binding: null })
                setRecording(false)
                setError(null)
              }}
            >
              {translate('appRail.removeShortcut', 'Remove shortcut')}
            </Button>
          ) : null}
        </div>
        {error ? (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export function useRailShortcuts(activate: (id: DockToolId) => boolean): void {
  const activateTool = useEffectEvent(activate)
  useEffect(() => {
    const platform = getShortcutPlatform()
    const keydown = (event: KeyboardEvent): void => {
      const { shortcuts } = dockLayoutStore.getSnapshot()
      if (
        shortcuts.length === 0 ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        (!event.metaKey && !event.ctrlKey && !event.altKey)
      ) {
        return
      }
      const input = {
        key: event.key,
        code: event.code,
        meta: event.metaKey,
        control: event.ctrlKey,
        alt: event.altKey,
        shift: event.shiftKey
      }
      const match = shortcuts.find(({ binding }) =>
        keybindingMatchesInput(binding, input, platform)
      )
      if (match && !hasVisibleOverlay() && activateTool(match.id)) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    addAppKeyListener('keydown', keydown)
    return () => removeAppKeyListener('keydown', keydown)
  }, [])
}
