import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Bot, PanelsTopLeft } from 'lucide-react'
import { AvatarWorkspaceLauncherMenu } from '../avatar/AvatarWorkspaceLauncherMenu'
import { useAvatarWorkspaceEnabled } from '../avatar/avatar-workspace'
import { useAvatarState } from '../avatar/use-avatar-state'
import { avatarIndicator, AVATAR_TONE_ICON_CLASS } from '../avatar/AvatarStatusSegment'
import { openAvatarTab } from '../avatar/open-avatar-tab'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { FloatingTerminalIconContextMenu } from './FloatingTerminalIconContextMenu'
import { useShortcutKeyDetails } from '@/hooks/useShortcutLabel'
import { useAppStore } from '@/store'
import { selectFloatingWorkspaceHasUnread } from '@/store/selectors'
import {
  anchorFloatingTerminalTriggerPosition,
  clampFloatingTerminalTriggerPosition,
  getDefaultFloatingTerminalTriggerCommittedPosition,
  getDefaultFloatingTerminalTriggerPosition,
  persistFloatingTerminalTriggerPosition,
  readPersistedFloatingTerminalTriggerPosition,
  resolveFloatingTerminalTriggerCommittedPosition,
  resolveFloatingTerminalTriggerPosition,
  shouldReconcileFloatingTerminalTriggerPosition,
  type FloatingTerminalTriggerCommittedPosition,
  type FloatingTerminalTriggerPosition,
  type FloatingTerminalTriggerPositionSource
} from './floating-terminal-trigger-position'
import { translate } from '@/i18n/i18n'
import { ShortcutKeyCombo } from '../ShortcutKeyCombo'

const FLOATING_TERMINAL_TRIGGER_DRAG_THRESHOLD = 4

type FloatingTerminalTriggerPositionState = {
  committedPosition: FloatingTerminalTriggerCommittedPosition
  position: FloatingTerminalTriggerPosition
  source: FloatingTerminalTriggerPositionSource
}

function readInitialTriggerPosition(): FloatingTerminalTriggerPositionState {
  const defaultCommittedPosition = getDefaultFloatingTerminalTriggerCommittedPosition()
  const defaultPosition = getDefaultFloatingTerminalTriggerPosition()
  if (typeof window === 'undefined') {
    return {
      committedPosition: defaultCommittedPosition,
      position: defaultPosition,
      source: 'default'
    }
  }
  const persistedPosition = readPersistedFloatingTerminalTriggerPosition()
  return persistedPosition
    ? {
        committedPosition: persistedPosition,
        position: shouldReconcileFloatingTerminalTriggerPosition('user')
          ? resolveFloatingTerminalTriggerPosition(persistedPosition, 'user')
          : resolveFloatingTerminalTriggerCommittedPosition(persistedPosition),
        source: 'user'
      }
    : {
        committedPosition: defaultCommittedPosition,
        position: defaultPosition,
        source: 'default'
      }
}

export function FloatingTerminalToggleButton({
  open,
  onToggle
}: {
  open: boolean
  onToggle: () => void
}): React.JSX.Element {
  // Memoized: subscribe so a language change still repaints its labels.
  useTranslation()
  const shortcut = useShortcutKeyDetails('floatingTerminal.toggle')
  const avatarEnabled = useAvatarWorkspaceEnabled()
  const { state: avatarState } = useAvatarState()
  const indicator = avatarIndicator(avatarState)
  // Why: show an attention dot while minimized (closed) when any floating-
  // workspace tab still has an unacknowledged bell or agent completion. Derived
  // from the shared unread maps, so it clears when the user engages with — or
  // closes — the offending tab (see selectFloatingWorkspaceHasUnread).
  const hasFloatingUnread = useAppStore(selectFloatingWorkspaceHasUnread)
  const showAttentionDot = !open && hasFloatingUnread
  const initialPositionState = useRef<FloatingTerminalTriggerPositionState | null>(null)
  if (initialPositionState.current === null) {
    initialPositionState.current = readInitialTriggerPosition()
  }
  const positionSourceRef = useRef<FloatingTerminalTriggerPositionSource>(
    initialPositionState.current.source
  )
  const committedPositionRef = useRef<FloatingTerminalTriggerCommittedPosition>(
    initialPositionState.current.committedPosition
  )
  const [position, setPosition] = useState(initialPositionState.current.position)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    left: number
    top: number
    moved: boolean
  } | null>(null)
  const stagedPositionRef = useRef<FloatingTerminalTriggerPosition | null>(null)
  const suppressClickRef = useRef(false)

  const previewPosition = useCallback((nextPosition: FloatingTerminalTriggerPosition): void => {
    const clamped = clampFloatingTerminalTriggerPosition(nextPosition)
    stagedPositionRef.current = clamped
    setPosition(clamped)
  }, [])

  const commitPosition = useCallback((nextPosition: FloatingTerminalTriggerPosition): void => {
    stagedPositionRef.current = null
    const clamped = clampFloatingTerminalTriggerPosition(nextPosition)
    setPosition(clamped)
    const anchoredPosition = anchorFloatingTerminalTriggerPosition(clamped)
    if (!anchoredPosition) {
      return
    }
    committedPositionRef.current = anchoredPosition
    positionSourceRef.current = 'user'
    persistFloatingTerminalTriggerPosition(anchoredPosition)
  }, [])

  const reconcilePosition = useCallback((): void => {
    setPosition((current) => {
      if (!shouldReconcileFloatingTerminalTriggerPosition(positionSourceRef.current)) {
        // Why: a startup-size viewport must not overwrite an intentional saved
        // drag position with the safety clamp before the renderer finishes sizing.
        return current
      }
      const next = resolveFloatingTerminalTriggerPosition(
        committedPositionRef.current,
        positionSourceRef.current
      )
      return next
    })
  }, [])

  useLayoutEffect(() => {
    // Why: Electron can mount before the renderer has final viewport dimensions;
    // default positions should re-anchor to bottom-right before first paint.
    reconcilePosition()
  }, [reconcilePosition])

  useEffect(() => {
    const handleResize = (): void => reconcilePosition()
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [reconcilePosition])

  const handlePointerDown = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) {
      return
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: position.left,
      top: position.top,
      moved: false
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (!drag.moved && Math.hypot(dx, dy) < FLOATING_TERMINAL_TRIGGER_DRAG_THRESHOLD) {
      return
    }
    drag.moved = true
    previewPosition({
      left: drag.left + dx,
      top: drag.top + dy
    })
  }

  const handlePointerEnd = (event: React.PointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }
    suppressClickRef.current = drag.moved
    if (drag.moved && stagedPositionRef.current) {
      commitPosition(stagedPositionRef.current)
    }
    dragRef.current = null
  }

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>): void => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (avatarEnabled) {
      openAvatarTab()
    } else {
      onToggle()
    }
  }

  const LauncherMenu = avatarEnabled ? AvatarWorkspaceLauncherMenu : FloatingTerminalIconContextMenu

  return (
    <LauncherMenu
      currentLocation="floating-button"
      // Why: keep the toggle/minimize control above the z-[45] panel so it stays
      // clickable where the two overlap.
      className="fixed z-[46]"
      style={{ left: position.left, top: position.top }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            // Use the same quiet surface, border and floating elevation as other launchers.
            className="relative cursor-grab rounded-lg border-border bg-card text-card-foreground shadow-floating hover:bg-accent hover:text-accent-foreground active:cursor-grabbing"
            data-floating-terminal-toggle
            data-avatar-tone={avatarEnabled ? indicator.tone : undefined}
            aria-label={
              avatarEnabled
                ? indicator.ariaLabel
                : open
                  ? translate('components.workspace.minimize', 'Minimize floating workspace')
                  : showAttentionDot
                    ? translate(
                        'components.workspace.newActivity',
                        'Show floating workspace, new activity'
                      )
                    : translate('components.workspace.show', 'Show floating workspace')
            }
            aria-pressed={avatarEnabled ? undefined : open}
            aria-expanded={avatarEnabled ? open : undefined}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            onClick={handleClick}
          >
            {avatarEnabled ? (
              <Bot className={cn('size-4', AVATAR_TONE_ICON_CLASS[indicator.tone])} aria-hidden />
            ) : (
              <PanelsTopLeft className="size-4" aria-hidden />
            )}
            {avatarEnabled && indicator.count > 0 ? (
              <span
                data-testid="avatar-workspace-attention-count"
                className="absolute -right-1 -top-1 rounded-full bg-secondary px-1 text-3xs font-semibold text-secondary-foreground"
              >
                {indicator.count}
              </span>
            ) : null}
            {showAttentionDot && (!avatarEnabled || indicator.count === 0) ? (
              // Why: amber matches Quirky's "needs attention / unread" convention
              // (the tab-unread bell); the ring matches the button fill so the
              // dot reads on both light (bg-card) and dark (dark:bg-accent).
              <span
                aria-hidden
                data-floating-terminal-attention
                className="pointer-events-none absolute right-1 top-1 size-2 rounded-full bg-status-warning ring-2 ring-card dark:ring-accent"
              />
            ) : null}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="left" sideOffset={6}>
          {avatarEnabled
            ? indicator.ariaLabel
            : translate('components.workspace.launcherAction', '{{action}} floating workspace', {
                action: open ? 'Minimize' : 'Show'
              })}
          {!avatarEnabled ? (
            <ShortcutKeyCombo keys={shortcut.keys} doubleTap={shortcut.doubleTap} />
          ) : null}
        </TooltipContent>
      </Tooltip>
    </LauncherMenu>
  )
}
