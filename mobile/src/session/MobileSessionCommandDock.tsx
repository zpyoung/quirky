import { useState } from 'react'
import { View, Text, TextInput, Pressable } from 'react-native'
import { hostOs } from '../platform/host-os'
import { Keyboard as KeyboardIcon } from 'lucide-react-native'
import { getTerminalLiveInputKeyboardType } from '../terminal/terminal-keyboard-type'
import { TextInputModal } from '../components/TextInputModal'
import { writeTerminalLiveInputText } from '../terminal/terminal-live-input-text-write'
import { MobileTerminalInputActions } from './MobileTerminalInputActions'
import { MobileTerminalToolbar } from './MobileTerminalToolbar'
import type { TerminalToolbarModifiers } from './use-terminal-toolbar-modifiers'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { styles } from './mobile-session-styles'
import type { MobileSessionController } from './use-mobile-session-controller'

// Markdown, file, browser and chat tabs bring their own input; only terminals get the dock and its keys.
export function sessionCommandDockShown(controller: MobileSessionController): boolean {
  return (
    !controller.activeMarkdownTab &&
    !controller.activeFileTab &&
    !controller.activeBrowserTab &&
    !controller.showNativeChat
  )
}

export function MobileSessionCommandDock({
  controller,
  keysInRail,
  modifiers
}: {
  controller: MobileSessionController
  keysInRail: boolean
  modifiers: TerminalToolbarModifiers
}) {
  useMobileColorScheme()
  const {
    activeHandle,
    bufferedTerminalDraftState,
    handleSend,
    insets,
    liveInputCapture,
    dictationMode,
    liveInputRef,
    dictationEnabled,
    handleLiveInputChange,
    handleLiveInputKeyPress,
    handleAccessoryKey,
    bindLiveInputField,
    submitLiveInput,
    canSend,
    focusLiveInput,
    dismissSoftwareKeyboard,
    dictation,
    cancelDictation,
    handleDictationToggle,
    handleDictationPressIn,
    handleDictationPressOut,
    isAttaching,
    attachImage,
    keyboardHeight,
    keyboardLift
  } = controller
  const [draftHandle, setDraftHandle] = useState<string | null>(null)
  if (!sessionCommandDockShown(controller)) {
    return null
  }
  const trailing = (
    <>
      <MobileTerminalInputActions
        canSend={canSend}
        isAttaching={isAttaching}
        dictation={dictation}
        dictationMode={dictationMode}
        dictationEnabled={dictationEnabled}
        buttonStyle={styles.dictationButton}
        activeButtonStyle={styles.dictationButtonActive}
        disabledButtonStyle={styles.sendButtonDisabled}
        onAttachImage={() => void attachImage('library')}
        onAttachFile={() => void attachImage('files')}
        onDictationToggle={handleDictationToggle}
        onDictationPressIn={handleDictationPressIn}
        onDictationPressOut={handleDictationPressOut}
        onDictationCancel={cancelDictation}
      />
      <Pressable
        style={[styles.dictationButton, !canSend && styles.sendButtonDisabled]}
        disabled={!canSend}
        onPress={keyboardHeight > 0 ? dismissSoftwareKeyboard : focusLiveInput}
        accessibilityRole="button"
        accessibilityLabel={keyboardHeight > 0 ? 'Dismiss keyboard' : 'Show terminal keyboard'}
      >
        <KeyboardIcon size={18} color={colors.textPrimary} />
      </Pressable>
    </>
  )
  return (
    <View
      style={[
        styles.commandDock,
        { paddingBottom: insets.bottom, transform: [{ translateY: -keyboardLift }] }
      ]}
    >
      {bufferedTerminalDraftState.input.length > 0 && (
        <Pressable
          style={styles.stagedCommand}
          onPress={() => setDraftHandle(activeHandle)}
          accessibilityRole="button"
          accessibilityLabel="Review staged command"
        >
          <Text style={styles.accessoryKeyText}>Review staged command</Text>
        </Pressable>
      )}
      {keysInRail ? (
        <View style={styles.railTerminalActions}>{trailing}</View>
      ) : (
        <MobileTerminalToolbar controller={controller} modifiers={modifiers} trailing={trailing} />
      )}
      <View pointerEvents="none" style={styles.liveInputClip}>
        <TextInput
          ref={bindLiveInputField}
          style={styles.liveInputCapture}
          value={liveInputCapture}
          onChange={(event) => {
            const { text } = event.nativeEvent
            const composing =
              'isComposing' in event.nativeEvent && event.nativeEvent.isComposing === true
            if (!composing && text.startsWith(liveInputCapture)) {
              const added = text.slice(liveInputCapture.length)
              if (added.length === 1) {
                const chord = modifiers.chord(added)
                if (chord) {
                  writeTerminalLiveInputText(liveInputRef, liveInputCapture)
                  void handleAccessoryKey(chord)
                  return
                }
              }
            }
            handleLiveInputChange(event)
          }}
          onKeyPress={handleLiveInputKeyPress}
          onSubmitEditing={() => {
            const chord = modifiers.chord('enter')
            if (chord) {
              void handleAccessoryKey(chord)
            } else {
              submitLiveInput()
            }
          }}
          accessibilityLabel="Live terminal input"
          showSoftInputOnFocus
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          smartInsertDelete={false}
          autoComplete="off"
          keyboardType={getTerminalLiveInputKeyboardType(hostOs())}
          returnKeyType="default"
          blurOnSubmit={false}
          editable={canSend}
          importantForAutofill="no"
        />
      </View>
      <TextInputModal
        visible={draftHandle !== null && draftHandle === activeHandle}
        title="Staged terminal command"
        defaultValue={bufferedTerminalDraftState.input}
        submitLabel={canSend ? 'Send' : 'Save'}
        onCancel={() => setDraftHandle(null)}
        onSubmit={(value) => {
          setDraftHandle(null)
          if (draftHandle === activeHandle) {
            if (canSend) {
              void handleSend(value)
            } else {
              bufferedTerminalDraftState.setInput(value)
            }
          }
        }}
      />
    </View>
  )
}
