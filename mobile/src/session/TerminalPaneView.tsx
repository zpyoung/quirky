import { useCallback, useEffect, useState } from 'react'
import { AppState, StyleSheet, View } from 'react-native'
import { useFocusEffect } from 'expo-router'
import type { TerminalFrame } from '../terminal/terminal-webview-messages'
import { TerminalWebView } from '../terminal/TerminalWebView'
import type {
  MobileTerminalHostSettings,
  TerminalFontStyle
} from '../terminal/terminal-display-options'
import type {
  MobileTerminalTheme,
  TerminalKeyboardAvoidanceMetrics,
  TerminalModes,
  TerminalPointerInput,
  TerminalSelectionEvents,
  TerminalWebViewHandle
} from '../terminal/terminal-webview-contract'
import type { TerminalSplitAxis } from './use-mobile-session-terminal-layout'

type TerminalPaneViewProps = {
  handle: string
  active: boolean
  visible: boolean
  splitAxis?: TerminalSplitAxis
  trailing?: boolean
  keyboardLift: number
  terminalTheme?: MobileTerminalTheme
  terminalHostSettings?: MobileTerminalHostSettings
  terminalFontStyle?: TerminalFontStyle
  textScale: number
  onRef: (handle: string, ref: TerminalWebViewHandle | null) => void
  onFrame: (handle: string, frame: TerminalFrame) => void
  onWebReady: (handle: string) => void
  onSelectionMode: (handle: string, active: boolean) => void
  onSelectionCopy: (handle: string, text: string) => void
  onSelectionEvicted: (handle: string) => void
  onClipboardWrite: (handle: string, text: string) => void
  onModesChanged: (handle: string, modes: TerminalModes) => void
  onKeyboardAvoidanceMetrics: (handle: string, metrics: TerminalKeyboardAvoidanceMetrics) => void
  onHaptic: (kind: 'selection' | 'success' | 'error' | 'edge-bump') => void
  onTerminalInput: (handle: string, bytes: string, input?: TerminalPointerInput) => void
  onTerminalQueryReply: (handle: string, bytes: string) => void
  onTerminalTap: (handle: string) => void
  onFileTap: (
    handle: string,
    ...tap: Parameters<NonNullable<TerminalSelectionEvents['onFileTap']>>
  ) => void
  onOpenUrl: (handle: string, url: string) => void
  onTextScaleChange: (scale: number) => void
  onCellBoxChange: (handle: string) => void
}

export function TerminalPaneView({
  handle,
  active,
  visible,
  splitAxis,
  trailing,
  keyboardLift,
  terminalTheme,
  terminalHostSettings,
  terminalFontStyle,
  textScale,
  onRef,
  onFrame,
  onWebReady,
  onSelectionMode,
  onSelectionCopy,
  onSelectionEvicted,
  onClipboardWrite,
  onModesChanged,
  onKeyboardAvoidanceMetrics,
  onHaptic,
  onTerminalInput,
  onTerminalQueryReply,
  onTerminalTap,
  onFileTap,
  onOpenUrl,
  onTextScaleChange,
  onCellBoxChange
}: TerminalPaneViewProps) {
  const [routeFocused, setRouteFocused] = useState(false)
  useFocusEffect(
    useCallback(() => {
      setRouteFocused(true)
      return () => setRouteFocused(false)
    }, [])
  )
  const [appActive, setAppActive] = useState(() => AppState.currentState === 'active')
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) =>
      setAppActive(state === 'active')
    )
    return () => subscription.remove()
  }, [])
  const setRef = useCallback(
    (ref: TerminalWebViewHandle | null) => {
      onRef(handle, ref)
    },
    [handle, onRef]
  )
  useEffect(() => {
    if (visible) {
      onCellBoxChange(handle)
    }
  }, [visible, handle, onCellBoxChange])

  return (
    <View
      pointerEvents={visible ? 'auto' : 'none'}
      accessibilityState={{ selected: active }}
      onLayout={({
        nativeEvent: {
          layout: { width, height }
        }
      }) => onFrame(handle, { width, height })}
      style={[
        styles.terminalPane,
        splitAxis === 'columns' && (trailing ? styles.rightPane : styles.leftPane),
        splitAxis === 'rows' && (trailing ? styles.bottomPane : styles.topPane),
        Boolean(splitAxis) && styles.splitPane,
        !visible && styles.terminalPaneHidden
      ]}
    >
      <TerminalWebView
        ref={setRef}
        style={[
          styles.terminalWebView,
          keyboardLift > 0 && { transform: [{ translateY: -keyboardLift }] }
        ]}
        terminalTheme={terminalTheme}
        textScale={textScale}
        shownAtMount={visible}
        interactionActive={visible && appActive && routeFocused}
        terminalHostSettings={terminalHostSettings}
        terminalFontStyle={terminalFontStyle}
        onWebReady={() => onWebReady(handle)}
        onSelectionMode={(a) => onSelectionMode(handle, a)}
        onSelectionCopy={(t) => onSelectionCopy(handle, t)}
        onSelectionEvicted={() => onSelectionEvicted(handle)}
        onClipboardWrite={(t) => onClipboardWrite(handle, t)}
        onModesChanged={(m) => onModesChanged(handle, m)}
        onKeyboardAvoidanceMetrics={(m) => onKeyboardAvoidanceMetrics(handle, m)}
        onHaptic={onHaptic}
        onTerminalInput={(bytes, input) => onTerminalInput(handle, bytes, input)}
        onTerminalQueryReply={(bytes) => onTerminalQueryReply(handle, bytes)}
        onTerminalTap={() => onTerminalTap(handle)}
        onFileTap={(...tap) => onFileTap(handle, ...tap)}
        onOpenUrl={(url) => onOpenUrl(handle, url)}
        onTextScaleChange={onTextScaleChange}
        onCellBoxChange={() => {
          if (visible) {
            onCellBoxChange(handle)
          }
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  terminalPane: {
    ...StyleSheet.absoluteFillObject
  },
  splitPane: { overflow: 'hidden' },
  leftPane: { right: '50%' },
  rightPane: { left: '50%' },
  topPane: { bottom: '50%' },
  bottomPane: { top: '50%' },
  terminalPaneHidden: {
    opacity: 0
  },
  terminalWebView: {
    flex: 1
  }
})
