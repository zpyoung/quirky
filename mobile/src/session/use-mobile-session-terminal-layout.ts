import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useWindowDimensions } from 'react-native'
import type { MobileSessionNativeChatDictationModel } from './use-mobile-session-native-chat-dictation'

export type MobileTerminalLayout = 'single' | 'auto' | 'columns' | 'rows'
export type TerminalSplitAxis = 'columns' | 'rows'
type TerminalPair = readonly [string, string]

export function resolveTerminalPair(
  terminals: readonly { handle: string }[],
  active: string,
  previous: TerminalPair | null,
  previouslyActive: string | null
): TerminalPair | null {
  if (terminals.length < 2) {
    return null
  }
  const exists = (handle: string) => terminals.some((terminal) => terminal.handle === handle)
  if (!exists(active)) {
    return null
  }
  if (previous?.includes(active) && previous.every(exists)) {
    return previous
  }
  // A third tab takes the focused slot, not the companion's slot.
  const existing =
    previous?.find(
      (handle) => handle !== active && handle !== previouslyActive && exists(handle)
    ) ?? previous?.find((handle) => handle !== active && exists(handle))
  const companion = existing ?? terminals.find((terminal) => terminal.handle !== active)?.handle
  if (!companion) {
    return null
  }
  return previous?.[0] === companion ? [companion, active] : [active, companion]
}

export function useMobileSessionTerminalLayout(scope: MobileSessionNativeChatDictationModel) {
  const { activeHandle, terminals, showNativeChat, worktreeId } = scope
  const [selection, setSelection] = useState<{
    worktreeId: string
    mode: MobileTerminalLayout
    pair: TerminalPair | null
    previouslyActive: string | null
  }>({ worktreeId, mode: 'single', pair: null, previouslyActive: null })
  const mode = selection.worktreeId === worktreeId ? selection.mode : 'single'
  const { width, height } = useWindowDimensions()
  const single = useMemo(() => (activeHandle ? [activeHandle] : []), [activeHandle])
  const pair = useMemo(() => {
    if (!activeHandle || showNativeChat || mode === 'single') {
      return null
    }
    return resolveTerminalPair(terminals, activeHandle, selection.pair, selection.previouslyActive)
  }, [activeHandle, mode, selection.pair, selection.previouslyActive, showNativeChat, terminals])
  if (pair && (selection.pair !== pair || selection.previouslyActive !== activeHandle)) {
    setSelection({ worktreeId, mode, pair, previouslyActive: activeHandle })
  }
  const visibleTerminalHandles = pair ?? single
  const visibleTerminalHandlesRef = useRef<readonly string[]>(visibleTerminalHandles)
  useLayoutEffect(() => {
    visibleTerminalHandlesRef.current = visibleTerminalHandles
  }, [visibleTerminalHandles])
  const terminalSplitAxis: TerminalSplitAxis | null = pair
    ? mode === 'columns' || (mode === 'auto' && width >= height)
      ? 'columns'
      : 'rows'
    : null
  return {
    terminalLayout: mode,
    terminalSplitAxis,
    visibleTerminalHandles,
    visibleTerminalHandlesRef,
    setTerminalLayout: (next: MobileTerminalLayout) => {
      setSelection((current) => ({
        worktreeId,
        mode: next,
        pair: current.worktreeId === worktreeId ? current.pair : null,
        previouslyActive: activeHandle
      }))
    }
  }
}

export type MobileSessionTerminalLayoutModel = MobileSessionNativeChatDictationModel &
  ReturnType<typeof useMobileSessionTerminalLayout>
