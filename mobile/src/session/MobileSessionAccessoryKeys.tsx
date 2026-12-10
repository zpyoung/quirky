import { useEffect, useState } from 'react'
import { View, Text, ScrollView, Pressable } from 'react-native'
import {
  ChevronDown,
  Gamepad2,
  Keyboard as KeyboardIcon,
  Monitor,
  Plus,
  Smartphone
} from 'lucide-react-native'
import { triggerMediumImpact } from '../platform/haptics'
import { TERMINAL_ACCESSORY_KEYS } from '../terminal/terminal-accessory-keys'
import { keepHeldPressThroughLongPress } from './held-press-long-press'
import { isTerminalPhoneDisplayMode } from './mobile-session-route-helpers'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { colors } from '../theme/mobile-theme'
import { styles } from './mobile-session-styles'
import { useKeyboardPersistingTaps } from '../platform/keyboard-persisting-taps'
import type { MobileSessionController } from './use-mobile-session-controller'
import type { TerminalToolbarModifiers } from './use-terminal-toolbar-modifiers'

const DIRECTION_KEYS = new Set([
  'arrowUp',
  'arrowLeft',
  'arrowRight',
  'arrowDown',
  'backspace',
  'delete'
])
const railDirectionKeys = TERMINAL_ACCESSORY_KEYS.filter((key) => DIRECTION_KEYS.has(key.id))

// The Duo keeps its physical key rail even when the bottom toolbar is hidden.
export function MobileSessionAccessoryKeys({
  controller,
  modifiers
}: {
  controller: MobileSessionController
  modifiers: TerminalToolbarModifiers
}) {
  useMobileColorScheme()
  const {
    activeHandle,
    customKeys,
    setShowCustomKeyModal,
    setDeleteKeyTarget,
    visibleBuiltInAccessoryKeys,
    terminalModes,
    canPaste,
    canSend,
    toggleDisplayMode,
    handleAccessoryKey,
    dismissSoftwareKeyboard,
    stopAccessoryRepeat,
    startAccessoryRepeat,
    handlePaste,
    keyboardLift
  } = controller
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const [directionsOpen, setDirectionsOpen] = useState(false)
  // An unmounting Pressable never fires onPressOut, so a held key would outlive its strip.
  useEffect(() => stopAccessoryRepeat, [directionsOpen, stopAccessoryRepeat])
  return (
    <View ref={keepsKeyboard} style={styles.accessoryRail}>
      {/* Why: fixed keyboard escape hatch; outside ScrollView + shortcut path so it can't scroll away or be hidden (#5106). */}
      {keyboardLift > 0 && (
        <Pressable
          style={({ pressed }) => [
            styles.keyboardDismissKeyVertical,
            pressed && styles.accessoryKeyPressed
          ]}
          onPress={dismissSoftwareKeyboard}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Dismiss keyboard"
          accessibilityHint="Hides the software keyboard and keeps the current terminal session open."
        >
          <View style={styles.keyboardDismissGlyph}>
            <KeyboardIcon size={15} color={colors.textSecondary} strokeWidth={2} />
            <ChevronDown
              size={10}
              color={colors.textSecondary}
              strokeWidth={2.5}
              style={styles.keyboardDismissChevron}
            />
          </View>
        </Pressable>
      )}
      {/* Why: default tap handling makes the first accessory-key tap dismiss the keyboard and get swallowed (#5106). */}
      <ScrollView
        style={styles.accessoryScrollVertical}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.accessoryContentVertical}
        keyboardShouldPersistTaps="always"
      >
        <Pressable
          style={[
            styles.accessoryKey,
            styles.accessoryKeyVertical,
            directionsOpen && styles.accessoryKeyActive
          ]}
          accessibilityRole="button"
          accessibilityLabel="D-pad"
          accessibilityState={{ expanded: directionsOpen }}
          onPress={() => setDirectionsOpen(!directionsOpen)}
        >
          <Gamepad2 size={18} color={directionsOpen ? colors.bgBase : colors.textPrimary} />
        </Pressable>
        {(['ctrl', 'alt', 'shift'] as const).map((id) => (
          <Pressable
            key={id}
            style={[
              styles.accessoryKey,
              styles.accessoryKeyVertical,
              modifiers.state[id] !== 'off' && styles.accessoryKeyActive
            ]}
            accessibilityRole="button"
            accessibilityState={{ selected: modifiers.state[id] !== 'off' }}
            disabled={!canSend}
            onPress={() => modifiers.tap(id)}
          >
            <Text
              style={[
                styles.accessoryKeyText,
                modifiers.state[id] !== 'off' && styles.accessoryKeyTextActive
              ]}
            >
              {id === 'ctrl' ? 'Ctrl' : id === 'alt' ? 'Alt' : 'Shift'}
            </Text>
          </Pressable>
        ))}
        <Pressable
          style={({ pressed }) => [
            styles.accessoryKey,
            styles.accessoryKeyVertical,
            pressed && styles.accessoryKeyPressed,
            !canSend && styles.accessoryKeyDisabled
          ]}
          disabled={!canSend}
          onPress={() => {
            if (activeHandle) {
              void toggleDisplayMode(activeHandle)
            }
          }}
          accessibilityLabel={
            isTerminalPhoneDisplayMode(activeHandle, terminalModes)
              ? 'Switch to desktop mode'
              : 'Switch to phone mode'
          }
        >
          {isTerminalPhoneDisplayMode(activeHandle, terminalModes) ? (
            <Monitor size={14} color={canSend ? colors.textSecondary : colors.textMuted} />
          ) : (
            <Smartphone size={14} color={canSend ? colors.textSecondary : colors.textMuted} />
          )}
        </Pressable>
        {canPaste && (
          <Pressable
            style={({ pressed }) => [
              styles.accessoryKey,
              styles.accessoryKeyVertical,
              pressed && styles.accessoryKeyPressed,
              !canSend && styles.accessoryKeyDisabled
            ]}
            disabled={!canSend}
            onPress={() => void handlePaste()}
            accessibilityLabel="Paste from clipboard"
          >
            <Text style={[styles.accessoryKeyText, !canSend && styles.accessoryKeyTextDisabled]}>
              Paste
            </Text>
          </Pressable>
        )}
        {(directionsOpen ? railDirectionKeys : visibleBuiltInAccessoryKeys).map((key) => (
          <Pressable
            key={key.id}
            style={({ pressed }) => [
              styles.accessoryKey,
              styles.accessoryKeyVertical,
              pressed && styles.accessoryKeyPressed,
              !canSend && styles.accessoryKeyDisabled
            ]}
            disabled={!canSend}
            onPressIn={() => {
              if (!key.repeatable) {
                return
              }
              startAccessoryRepeat(modifiers.consume(key))
            }}
            onPressOut={() => {
              if (key.repeatable) {
                stopAccessoryRepeat()
              }
            }}
            onPress={() => {
              if (key.repeatable) {
                return
              }
              void handleAccessoryKey(modifiers.consume(key))
            }}
            onLongPress={key.repeatable ? keepHeldPressThroughLongPress : undefined}
            accessibilityLabel={key.accessibilityLabel ?? `Send ${key.label}`}
          >
            <Text style={[styles.accessoryKeyText, !canSend && styles.accessoryKeyTextDisabled]}>
              {key.label}
            </Text>
          </Pressable>
        ))}
        {customKeys.map((key) => (
          <Pressable
            key={key.id}
            style={({ pressed }) => [
              styles.accessoryKey,
              styles.accessoryKeyVertical,
              styles.customAccessoryKey,
              pressed && styles.accessoryKeyPressed,
              !canSend && styles.accessoryKeyDisabled
            ]}
            disabled={!canSend}
            onPress={() => void handleAccessoryKey({ bytes: key.bytes })}
            onLongPress={() => {
              triggerMediumImpact()
              setDeleteKeyTarget(key)
            }}
            delayLongPress={400}
            accessibilityLabel={`Send ${key.label}`}
          >
            <Text style={[styles.accessoryKeyText, !canSend && styles.accessoryKeyTextDisabled]}>
              {key.label}
            </Text>
          </Pressable>
        ))}
        <Pressable
          style={({ pressed }) => [
            styles.accessoryKey,
            styles.accessoryKeyVertical,
            pressed && styles.accessoryKeyPressed
          ]}
          onPress={() => setShowCustomKeyModal(true)}
          accessibilityLabel="Add custom shortcut"
        >
          <Plus size={14} color={colors.textSecondary} strokeWidth={2.2} />
        </Pressable>
      </ScrollView>
    </View>
  )
}
