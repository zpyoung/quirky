import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { PanResponder, Pressable, ScrollView, Text, View } from 'react-native'
import { Clipboard, Gamepad2, History, List, Monitor, Smartphone } from 'lucide-react-native'
import { ActionSheetModal, type ActionSheetAction } from '../components/ActionSheetModal'
import { useKeyboardPersistingTaps } from '../platform/keyboard-persisting-taps'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  TERMINAL_ACCESSORY_KEYS,
  type TerminalAccessoryKey
} from '../terminal/terminal-accessory-keys'
import { createTerminalLiveAccessoryInput } from '../terminal/terminal-live-accessory-input'
import {
  useTerminalInputHistory,
  clearTerminalInputHistory
} from '../terminal/terminal-input-history'
import { holdTerminalToolbarKey } from '../terminal/terminal-toolbar-key-hold'
import {
  useTerminalToolbarLayout,
  TOOLBAR_ACTION_LABELS
} from '../terminal/terminal-toolbar-layout'
import {
  terminalAgentShortcuts,
  AGENT_SHORTCUT_WRITE_GAP_MS,
  type TerminalAgentShortcut
} from '../terminal/terminal-agent-shortcuts'
import { isTerminalPhoneDisplayMode } from './mobile-session-route-helpers'
import type { MobileSessionController } from './use-mobile-session-controller'
import type { TerminalToolbarModifiers } from './use-terminal-toolbar-modifiers'

const KEYS = new Map(TERMINAL_ACCESSORY_KEYS.map((key) => [key.id, key]))
const FILL_KEYS = ['shiftTab', 'arrowUp', 'arrowDown']
const CONTROL_WIDTH = 36
const PAD_WIDTH = CONTROL_WIDTH * 3 + 2 * spacing.sm

export function MobileTerminalToolbar({
  controller,
  modifiers,
  trailing
}: {
  controller: MobileSessionController
  modifiers: TerminalToolbarModifiers
  trailing: ReactNode
}) {
  useMobileColorScheme()
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const {
    activeHandle,
    canPaste,
    canSend,
    customKeys,
    visibleBuiltInAccessoryKeys,
    terminalModes,
    handleAccessoryKey,
    handlePaste,
    handleManageShortcuts,
    toggleDisplayMode,
    startAccessoryRepeat,
    stopAccessoryRepeat,
    cancelAccessoryRepeat
  } = controller
  const { value: layout } = useTerminalToolbarLayout()
  const agentKeys = layout.agentKeys ? terminalAgentShortcuts(controller.activeSessionTab) : []
  const activeAgentTab = useRef(controller.activeSessionTab)
  activeAgentTab.current = controller.activeSessionTab
  const [panel, setPanel] = useState<'pad' | 'shortcuts' | 'history' | null>(null)
  const [width, setWidth] = useState(0)
  const [padPosition, setPadPosition] = useState({ x: 0, y: 0 })
  const padDragStart = useRef(padPosition)
  const [boundedPadX, boundedPadY] = [
    Math.min(Math.max(0, width - PAD_WIDTH), Math.max(0, padPosition.x)),
    Math.min(0, Math.max(-160, padPosition.y))
  ]
  const boundedPadPosition = useRef({ x: 0, y: 0 })
  boundedPadPosition.current = { x: boundedPadX, y: boundedPadY }
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          padDragStart.current = boundedPadPosition.current
        },
        onPanResponderMove: (_, gesture) => {
          setPadPosition({
            x: padDragStart.current.x + gesture.dx,
            y: padDragStart.current.y + gesture.dy
          })
        }
      }),
    []
  )
  const history = useTerminalInputHistory(panel === 'history')
  const held = useRef<{ key: string; release: () => void } | null>(null)
  const lastRelease = useRef<{ key: string; handled: boolean } | null>(null)
  useEffect(
    () => () => {
      held.current?.release()
      held.current = null
      cancelAccessoryRepeat()
    },
    [activeHandle, cancelAccessoryRepeat, panel]
  )

  const renderKey = (key: TerminalAccessoryKey) => {
    const send = () => void handleAccessoryKey(modifiers.consume(key))
    return (
      <Pressable
        key={key.id}
        style={({ pressed }) => [
          styles.item,
          pressed && styles.pressed,
          !canSend && styles.disabled
        ]}
        disabled={!canSend}
        accessibilityRole="button"
        accessibilityLabel={key.accessibilityLabel ?? `Send ${key.label}`}
        onPressIn={
          key.repeatable
            ? (event) => {
                held.current?.release()
                lastRelease.current = { key: key.id, handled: true }
                const input = modifiers.consume(key)
                startAccessoryRepeat(input)
                let release = () => {}
                const stop = () => {
                  if (held.current?.release === release) {
                    held.current = null
                    stopAccessoryRepeat()
                  }
                }
                const unbind = holdTerminalToolbarKey(event.nativeEvent, () => release())
                release = () => {
                  unbind()
                  stop()
                }
                held.current = { key: key.id, release }
              }
            : undefined
        }
        onPressOut={
          key.repeatable
            ? () => {
                if (held.current?.key === key.id) {
                  held.current.release()
                }
              }
            : undefined
        }
        onLongPress={key.repeatable ? () => {} : undefined}
        onPress={() => {
          if (
            !key.repeatable ||
            lastRelease.current?.key !== key.id ||
            !lastRelease.current.handled
          ) {
            send()
          }
          lastRelease.current = null
        }}
      >
        <Text style={styles.text}>{key.id === 'shiftTab' ? '⇧Tab' : key.label}</Text>
      </Pressable>
    )
  }
  const toolbarKey = (id: string) => {
    const key = KEYS.get(id)
    return key ? renderKey(key) : null
  }
  const action = (label: string, icon: ReactNode, run: () => void, disabled = !canSend) => (
    <Pressable
      key={label}
      style={({ pressed }) => [styles.item, pressed && styles.pressed, disabled && styles.disabled]}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={run}
    >
      {icon}
    </Pressable>
  )
  const modifier = (id: 'ctrl' | 'alt' | 'shift') => {
    const label = id === 'ctrl' ? 'Ctrl' : id === 'alt' ? 'Alt' : 'Shift'
    const selected = modifiers.state[id] !== 'off'
    return (
      <Pressable
        key={id}
        style={({ pressed }) => [
          styles.item,
          pressed && styles.pressed,
          selected && styles.selected,
          !canSend && styles.disabled
        ]}
        disabled={!canSend}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected }}
        onPress={() => modifiers.tap(id)}
        onLongPress={() => setPanel('shortcuts')}
      >
        <Text style={[styles.text, selected && styles.selectedText]}>{label}</Text>
      </Pressable>
    )
  }
  async function sendAgentShortcut(key: TerminalAgentShortcut) {
    const owner = activeAgentTab.current
    for (const [index, bytes] of key.writes.entries()) {
      if (index > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, AGENT_SHORTCUT_WRITE_GAP_MS))
      }
      if (
        owner?.id !== activeAgentTab.current?.id ||
        !activeHandle ||
        controller.activeHandleRef.current !== activeHandle ||
        !(await handleAccessoryKey({ bytes }, activeHandle))
      ) {
        return
      }
    }
  }
  const shortcutActions: ActionSheetAction[] = [
    ...(['shift', 'alt', 'ctrl'] as const).map((id) => ({
      label: `${id === 'ctrl' ? 'Ctrl' : id === 'alt' ? 'Alt' : 'Shift'} ${modifiers.state[id] === 'off' ? 'on' : 'off'}`,
      disabled: !canSend,
      onPress: () => modifiers.tap(id)
    })),
    ...agentKeys.map((key) => ({
      label: `Agent: ${key.label}`,
      disabled: !canSend,
      onPress: () => void sendAgentShortcut(key)
    })),
    ...visibleBuiltInAccessoryKeys.map((key) => ({
      label: key.accessibilityLabel ?? key.label,
      disabled: !canSend,
      onPress: () => void handleAccessoryKey(modifiers.consume(key))
    })),
    ...customKeys.map((key) => ({
      label: key.label,
      disabled: !canSend,
      onPress: () => void handleAccessoryKey(createTerminalLiveAccessoryInput(key))
    })),
    { label: 'Edit shortcuts', closeBeforePress: true, onPress: handleManageShortcuts }
  ]
  const phoneMode = isTerminalPhoneDisplayMode(activeHandle, terminalModes)
  const items = layout.ids.filter(
    (id) => !id.startsWith('custom:') || customKeys.some((key) => key.id === id.slice(7))
  )
  const leadingWidth = items.reduce((total, id) => {
    const label = id.startsWith('custom:')
      ? customKeys.find((key) => key.id === id.slice(7))?.label
      : KEYS.get(id)?.label
    return total + Math.max(CONTROL_WIDTH, (label?.length ?? 0) * 7 + 2 * spacing.xs)
  }, 0)
  const trailingWidth = CONTROL_WIDTH * (controller.dictationEnabled ? 3 : 2) + 4 * spacing.sm
  let spare = width - leadingWidth - trailingWidth
  const agentWidth = agentKeys.reduce(
    (total, key) => total + Math.max(CONTROL_WIDTH, key.label.length * 7 + 2 * spacing.xs),
    0
  )
  const showAgentKeys = agentKeys.length > 0 && agentWidth <= spare
  const fill = showAgentKeys
    ? []
    : FILL_KEYS.filter((id) => {
        if (items.includes(id) || spare < CONTROL_WIDTH) {
          return false
        }
        spare -= CONTROL_WIDTH
        return true
      })
  const filledKeyIds = fill.join(',')
  useEffect(() => {
    if (
      held.current &&
      FILL_KEYS.includes(held.current.key) &&
      !layout.ids.includes(held.current.key) &&
      !filledKeyIds.split(',').includes(held.current.key) &&
      panel !== 'pad'
    ) {
      held.current.release()
    }
  }, [filledKeyIds, layout.ids, panel])
  function renderItem(id: string) {
    switch (id) {
      case 'ctrl':
      case 'alt':
      case 'shift':
        return modifier(id)
      case 'dpad':
        return action(
          TOOLBAR_ACTION_LABELS[id],
          <Gamepad2 size={18} color={colors.textPrimary} />,
          () => setPanel(panel === 'pad' ? null : 'pad')
        )
      case 'shortcuts':
        return action(
          TOOLBAR_ACTION_LABELS[id],
          <List size={18} color={colors.textPrimary} />,
          () => setPanel('shortcuts')
        )
      case 'paste':
        return action(
          TOOLBAR_ACTION_LABELS[id],
          <Clipboard size={18} color={colors.textPrimary} />,
          () => void handlePaste(),
          !canSend || !canPaste
        )
      case 'history':
        return action(
          TOOLBAR_ACTION_LABELS[id],
          <History size={18} color={colors.textPrimary} />,
          () => setPanel('history')
        )
      case 'viewport':
        return action(
          phoneMode ? 'Switch to desktop mode' : 'Switch to phone mode',
          phoneMode ? (
            <Monitor size={16} color={colors.textPrimary} />
          ) : (
            <Smartphone size={16} color={colors.textPrimary} />
          ),
          () => {
            if (activeHandle) {
              void toggleDisplayMode(activeHandle)
            }
          }
        )
      default: {
        if (!id.startsWith('custom:')) {
          return toolbarKey(id)
        }
        const key = customKeys.find((candidate) => candidate.id === id.slice(7))
        return key
          ? action(
              `Send ${key.label}`,
              <Text style={styles.text}>{key.label}</Text>,
              () => void handleAccessoryKey(createTerminalLiveAccessoryInput(key))
            )
          : null
      }
    }
  }
  return (
    <View ref={keepsKeyboard} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {panel === 'pad' && (
        <View style={[styles.pad, { left: boundedPadX, bottom: 48 - boundedPadY }]}>
          <View {...pan.panHandlers} style={styles.padGrip}>
            <Text style={styles.text}>D-pad</Text>
          </View>
          <View style={styles.padRow}>{toolbarKey('arrowUp')}</View>
          <View style={styles.padRow}>
            {toolbarKey('arrowLeft')}
            {toolbarKey('arrowDown')}
            {toolbarKey('arrowRight')}
          </View>
          <View style={styles.padRow}>
            {toolbarKey('backspace')}
            {toolbarKey('delete')}
          </View>
        </View>
      )}
      <View style={styles.pill}>
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="always"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.items}
        >
          {items.map(renderItem)}
          {fill.map(toolbarKey)}
          {showAgentKeys &&
            agentKeys.map((key) =>
              action(
                `Agent: ${key.label}`,
                <Text style={styles.text}>{key.label}</Text>,
                () => void sendAgentShortcut(key)
              )
            )}
        </ScrollView>
        {trailing}
      </View>
      <ActionSheetModal
        visible={panel === 'shortcuts'}
        title="Terminal shortcuts"
        actions={shortcutActions}
        onClose={() => setPanel(null)}
      />
      {panel === 'history' && (
        <ActionSheetModal
          visible
          title="Terminal input history"
          message={history.length === 0 ? 'No recent dictation or chat messages.' : undefined}
          actions={[
            ...history.map((entry) => ({
              label: entry.text,
              disabled: !canSend,
              onPress: () => void handlePaste(entry.text)
            })),
            ...(history.length > 0
              ? [
                  {
                    label: 'Clear history',
                    destructive: true,
                    onPress: () => {
                      void clearTerminalInputHistory().catch(() =>
                        controller.showToast("Couldn't clear history")
                      )
                    }
                  }
                ]
              : [])
          ]}
          onClose={() => setPanel(null)}
        />
      )}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 42,
    borderRadius: 24,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    marginHorizontal: spacing.sm,
    marginVertical: spacing.xs,
    paddingHorizontal: spacing.xs
  },
  items: { flexGrow: 1, alignItems: 'center', justifyContent: 'space-evenly' },
  item: {
    minWidth: CONTROL_WIDTH,
    minHeight: CONTROL_WIDTH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    paddingHorizontal: spacing.xs
  },
  text: { color: colors.textPrimary, fontFamily: typography.monoFamily, fontSize: 12 },
  pressed: { backgroundColor: colors.borderSubtle },
  selected: { backgroundColor: colors.textPrimary },
  selectedText: { color: colors.bgBase },
  disabled: { opacity: 0.35 },
  pad: {
    position: 'absolute',
    zIndex: 1,
    width: PAD_WIDTH,
    borderRadius: 18,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
    padding: spacing.xs
  },
  padGrip: { alignSelf: 'stretch', alignItems: 'center', padding: spacing.xs },
  padRow: { flexDirection: 'row', justifyContent: 'center' }
}))
