import type { Dispatch, RefObject, SetStateAction } from 'react'
import { useState } from 'react'
import {
  ActivityIndicator,
  Image,
  Pressable,
  Text,
  TextInput,
  View,
  type PanResponderInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Copy,
  Ellipsis,
  ExternalLink,
  Keyboard,
  Monitor,
  RefreshCw
} from 'lucide-react-native'
import { ActionSheetModal } from '../components/ActionSheetModal'
import { useClipboardWriter } from '../platform/clipboard'
import { openExternalLink } from '../platform/external-link'
import type { BrowserPageInputQueue, BrowserTypingStep } from './browser-page-input-queue'
import { useMobileBrowserLiveTyping } from './use-mobile-browser-live-typing'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileBrowserAddressField } from './MobileBrowserAddressField'
import { MobileBrowserKeyRow } from './MobileBrowserKeyRow'
import { MobileBrowserLoadFailure } from './MobileBrowserLoadFailure'
import {
  MobileBrowserPointerModifiers,
  type BrowserPointerModifier
} from './MobileBrowserPointerModifiers'
import { MobileBrowserToolbarIconButton } from './MobileBrowserToolbarIconButton'
import { buttonColor } from './mobile-browser-frame-state'
import { mobileBrowserPaneStyles as styles } from './mobile-browser-pane-styles'
import type { BrowserFrameLayerBinding } from './browser-frame-pacer'
import type {
  BrowserFrameGeometry,
  BrowserTouchLayout,
  BrowserZoomState
} from './browser-touch-geometry'
import type { MobileBrowserViewMode } from './browser-screencast-request'
import type { MobileBrowserTab } from './MobileBrowserPane'
import type { BrowserDialogState } from './mobile-browser-stream-events'

// Why: seeds layer 0 as the visible one; the pacer owns opacity after mount, so a render must not.
const FRAME_LAYER_STYLES: [StyleProp<ViewStyle>, StyleProp<ViewStyle>] = [
  styles.browserImageLayer,
  [styles.browserImageLayer, styles.browserImageLayerHidden]
]

type MobileBrowserPaneViewProps = {
  addressFocused: boolean
  addressValue: string
  bottomInset: number
  browserViewMode: MobileBrowserViewMode
  busy: boolean
  controlsDisabled: boolean
  dialog: BrowserDialogState | null
  error: string | null
  frameGeometry: BrowserFrameGeometry | null
  frameLayers: readonly [BrowserFrameLayerBinding, BrowserFrameLayerBinding]
  goBack: () => void
  goForward: () => void
  inputQueue: BrowserPageInputQueue
  keyboardLift: number
  keyboardValue: string
  layoutRef: RefObject<BrowserTouchLayout | null>
  navigateToAddress: () => Promise<void>
  onToast: (message: string) => void
  panResponder: PanResponderInstance
  pointerModifiers: BrowserPointerModifier[]
  proceedCertificate?: () => Promise<void>
  reloadPage: () => void
  renderedFrameSource: { uri: string } | null
  selectBrowserViewMode: (mode: MobileBrowserViewMode) => void
  sendDialogCommand: (
    method: 'browser.dialogDismiss' | 'browser.dialogAccept',
    promptText?: string
  ) => Promise<void>
  sendKeyboardText: () => Promise<void>
  sendKeypress: (key: string) => Promise<void>
  sendLiveInput: (steps: readonly BrowserTypingStep[]) => Promise<boolean>
  setAddressFocused: Dispatch<SetStateAction<boolean>>
  setAddressValue: Dispatch<SetStateAction<string>>
  setKeyboardValue: Dispatch<SetStateAction<string>>
  setLayout: Dispatch<SetStateAction<BrowserTouchLayout | null>>
  setRootViewRef: (view: View | null) => void
  tab: MobileBrowserTab
  togglePointerModifier: (modifier: BrowserPointerModifier) => void
  zoom: BrowserZoomState
}

/**
 * The pane's chrome and the surface the frames paint into.
 *
 * "Never dark" holds only for a page that produces some frame that fits: with every frame over the
 * cap this sits on its busy spinner over an unpainted viewport, which the C6.6 device proof
 * measured with the area budget forced off — 299 dropped, 6 applied, the stream alive and no error
 * state, and nothing to look at. That is C6 ruling 1 working as written, not a failure of it: a
 * frame that does not fit is dropped rather than ending the stream. It is what the area budget
 * exists to keep from happening.
 */
export function MobileBrowserPaneView(props: MobileBrowserPaneViewProps) {
  useMobileColorScheme()
  const {
    addressFocused,
    addressValue,
    bottomInset,
    browserViewMode,
    busy,
    controlsDisabled,
    dialog,
    error,
    frameGeometry,
    frameLayers,
    goBack,
    goForward,
    inputQueue,
    keyboardLift,
    keyboardValue,
    layoutRef,
    navigateToAddress,
    onToast,
    panResponder,
    pointerModifiers,
    proceedCertificate,
    reloadPage,
    renderedFrameSource,
    selectBrowserViewMode,
    sendDialogCommand,
    sendKeyboardText,
    sendKeypress,
    sendLiveInput,
    setAddressFocused,
    setAddressValue,
    setKeyboardValue,
    setLayout,
    setRootViewRef,
    tab,
    togglePointerModifier,
    zoom
  } = props
  const [promptAnswer, setPromptAnswer] = useState<{ occurrence: number; text: string } | null>(
    null
  )
  const [showMenu, setShowMenu] = useState(false)
  const [showTextBox, setShowTextBox] = useState(false)
  const clipboard = useClipboardWriter()
  const typing = useMobileBrowserLiveTyping(inputQueue, sendLiveInput)
  const webUrl = /^https?:\/\//i.test(tab.url) ? tab.url : null
  function changePage(send: () => void | Promise<void>) {
    typing.blur()
    void inputQueue.enqueue(async () => {
      await send()
      return true
    }, true)
  }
  const promptText =
    promptAnswer?.occurrence === dialog?.occurrence ? promptAnswer?.text : undefined
  return (
    <View ref={setRootViewRef} style={styles.root}>
      <TextInput
        {...typing.inputProps}
        style={styles.liveTypingInput}
        accessibilityLabel="Type on page"
        autoCapitalize="none"
        autoCorrect={false}
        contextMenuHidden
        submitBehavior="submit"
        editable={!controlsDisabled}
      />

      <View
        style={styles.viewport}
        onLayout={(event) => {
          const next = {
            width: event.nativeEvent.layout.width,
            height: event.nativeEvent.layout.height
          }
          const current = layoutRef.current
          if (current && current.width === next.width && current.height === next.height) {
            return
          }
          layoutRef.current = next
          setLayout(next)
        }}
        {...panResponder.panHandlers}
      >
        {renderedFrameSource ? (
          <View style={styles.browserImageHost}>
            {frameGeometry ? (
              <View
                pointerEvents="none"
                style={[
                  styles.browserZoomOffset,
                  {
                    width: frameGeometry.renderedWidth,
                    height: frameGeometry.renderedHeight,
                    transform: [{ translateX: zoom.offsetX }, { translateY: zoom.offsetY }]
                  }
                ]}
              >
                <View
                  style={[
                    styles.browserFrameBox,
                    {
                      width: frameGeometry.renderedWidth,
                      height: frameGeometry.renderedHeight,
                      transform: [{ scale: zoom.scale }]
                    }
                  ]}
                >
                  {([0, 1] as const).map((layer) => (
                    <View
                      key={layer}
                      ref={frameLayers[layer].attachView}
                      pointerEvents="none"
                      style={FRAME_LAYER_STYLES[layer]}
                    >
                      <Image
                        ref={frameLayers[layer].attachImage}
                        source={renderedFrameSource}
                        resizeMode="stretch"
                        fadeDuration={0}
                        onLoad={frameLayers[layer].onLoad}
                        onError={frameLayers[layer].onError}
                        style={[
                          styles.browserImage,
                          {
                            width: frameGeometry.renderedWidth,
                            height: frameGeometry.renderedHeight
                          }
                        ]}
                      />
                    </View>
                  ))}
                </View>
              </View>
            ) : (
              ([0, 1] as const).map((layer) => (
                <View
                  key={layer}
                  ref={frameLayers[layer].attachView}
                  pointerEvents="none"
                  style={FRAME_LAYER_STYLES[layer]}
                >
                  <Image
                    ref={frameLayers[layer].attachImage}
                    source={renderedFrameSource}
                    resizeMode="contain"
                    fadeDuration={0}
                    onLoad={frameLayers[layer].onLoad}
                    onError={frameLayers[layer].onError}
                    style={styles.browserImageFill}
                  />
                </View>
              ))
            )}
          </View>
        ) : null}
        {tab.loadError ? <MobileBrowserLoadFailure loadError={tab.loadError} /> : null}
        {!renderedFrameSource || busy || error ? (
          <View pointerEvents={error && !busy ? 'auto' : 'none'} style={styles.overlay}>
            {/* Why: a stream can report ready and then deliver no frames, so key the
                indicator off actually having pixels or it clears into a blank pane. */}
            {busy || (!renderedFrameSource && !error) ? (
              <ActivityIndicator size="small" color={colors.textSecondary} />
            ) : null}
            {error ? (
              <>
                <Text style={styles.errorText}>{error}</Text>
                <Pressable
                  accessibilityRole="button"
                  disabled={controlsDisabled || busy}
                  onPress={reloadPage}
                  style={styles.dialogButton}
                >
                  <Text style={styles.dialogButtonText}>Retry</Text>
                </Pressable>
                {proceedCertificate ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={controlsDisabled || busy}
                    onPress={() => void proceedCertificate()}
                    style={styles.dialogButton}
                  >
                    <Text style={styles.dialogButtonText}>Proceed anyway</Text>
                  </Pressable>
                ) : null}
              </>
            ) : null}
          </View>
        ) : null}
        {dialog ? (
          <View style={styles.dialogOverlay}>
            <View style={styles.dialogCard}>
              <Text style={styles.dialogTitle}>Browser Dialog</Text>
              <Text style={styles.dialogMessage}>{dialog.message}</Text>
              {dialog.dialogType === 'prompt' ? (
                <TextInput
                  accessibilityLabel="Prompt response"
                  style={styles.keyboardInput}
                  value={promptText ?? dialog.defaultPromptText}
                  onChangeText={(text) => setPromptAnswer({ occurrence: dialog.occurrence, text })}
                  editable={dialog.pending === undefined}
                />
              ) : null}
              {/* The page is still blocked, so the buttons stay live and the card says why. */}
              {dialog.error ? <Text style={styles.dialogError}>{dialog.error}</Text> : null}
              <View style={styles.dialogActions}>
                {dialog.dialogType !== 'alert' ? (
                  <Pressable
                    disabled={dialog.pending !== undefined}
                    style={({ pressed }) => [
                      styles.dialogButton,
                      pressed && styles.dialogButtonPressed,
                      dialog.pending !== undefined && styles.dialogButtonDisabled
                    ]}
                    onPress={() => void sendDialogCommand('browser.dialogDismiss')}
                  >
                    <Text style={styles.dialogButtonText}>Cancel</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  disabled={dialog.pending !== undefined}
                  style={({ pressed }) => [
                    styles.dialogButton,
                    styles.dialogButtonPrimary,
                    pressed && styles.dialogButtonPressed,
                    dialog.pending !== undefined && styles.dialogButtonDisabled
                  ]}
                  onPress={() =>
                    void sendDialogCommand(
                      'browser.dialogAccept',
                      dialog.dialogType === 'prompt' ? promptText : undefined
                    )
                  }
                >
                  <Text style={[styles.dialogButtonText, styles.dialogButtonPrimaryText]}>OK</Text>
                </Pressable>
              </View>
            </View>
          </View>
        ) : null}
      </View>

      <View
        style={[
          styles.keyboardDock,
          { paddingBottom: bottomInset, transform: [{ translateY: -keyboardLift }] }
        ]}
      >
        {typing.focused || showTextBox ? (
          <MobileBrowserKeyRow
            disabled={controlsDisabled}
            onKeypress={typing.focused ? typing.pressKey : (key) => void sendKeypress(key)}
          />
        ) : null}
        {showTextBox ? (
          <View style={styles.inputRow}>
            <TextInput
              style={styles.keyboardInput}
              value={keyboardValue}
              onChangeText={setKeyboardValue}
              placeholder="Text to send"
              placeholderTextColor={colors.textMuted}
              editable={!controlsDisabled}
              onSubmitEditing={() => void sendKeyboardText()}
            />
            <Pressable
              style={[styles.sendButton, (controlsDisabled || !keyboardValue) && styles.disabled]}
              disabled={controlsDisabled || !keyboardValue}
              onPress={() => void sendKeyboardText()}
              accessibilityLabel="Send text to browser"
            >
              <ArrowUp size={18} color={buttonColor(!controlsDisabled && !!keyboardValue)} />
            </Pressable>
          </View>
        ) : null}
        <View style={styles.toolbar}>
          <MobileBrowserToolbarIconButton
            disabled={controlsDisabled || !tab.canGoBack}
            label="Back"
            onPress={() => changePage(goBack)}
          >
            <ChevronLeft size={17} color={buttonColor(!controlsDisabled && tab.canGoBack)} />
          </MobileBrowserToolbarIconButton>
          <MobileBrowserToolbarIconButton
            disabled={controlsDisabled}
            label={typing.focused ? 'Hide keyboard' : 'Type on page'}
            onPress={typing.focused ? typing.blur : typing.focus}
          >
            <Keyboard size={17} color={buttonColor(!controlsDisabled)} />
          </MobileBrowserToolbarIconButton>
          <MobileBrowserAddressField
            value={addressValue}
            onChangeText={setAddressValue}
            onFocus={() => setAddressFocused(true)}
            onBlur={() => setAddressFocused(false)}
            onSubmit={() => changePage(navigateToAddress)}
            focused={addressFocused}
            disabled={controlsDisabled}
            loading={tab.loading}
            loadFailed={tab.loadError != null}
          />
          <MobileBrowserToolbarIconButton
            disabled={controlsDisabled}
            label="Reload"
            onPress={() => changePage(reloadPage)}
          >
            <RefreshCw size={16} color={buttonColor(!controlsDisabled)} />
          </MobileBrowserToolbarIconButton>
          <MobileBrowserToolbarIconButton
            label="Browser options"
            disabled={false}
            onPress={() => setShowMenu(true)}
          >
            <Ellipsis size={16} color={colors.textPrimary} />
          </MobileBrowserToolbarIconButton>
        </View>
      </View>
      <ActionSheetModal
        visible={showMenu}
        title="Browser"
        actions={[
          {
            label: 'Forward',
            icon: ChevronRight,
            disabled: controlsDisabled || !tab.canGoForward,
            onPress: () => changePage(goForward)
          },
          {
            label: browserViewMode === 'mobile' ? 'Desktop site' : 'Mobile site',
            icon: Monitor,
            disabled: controlsDisabled,
            onPress: () =>
              changePage(() =>
                selectBrowserViewMode(browserViewMode === 'mobile' ? 'web' : 'mobile')
              )
          },
          {
            label: 'Copy address',
            icon: Copy,
            disabled: !tab.url,
            onPress: () => {
              void clipboard.writeText(tab.url).then(
                () => onToast('Address copied'),
                () => onToast('Could not copy the address')
              )
            }
          },
          ...(webUrl
            ? [
                {
                  label: 'Open in system browser',
                  icon: ExternalLink,
                  onPress: () => openExternalLink(webUrl)
                }
              ]
            : []),
          {
            label: showTextBox ? 'Hide text box' : 'Send a block of text',
            icon: Keyboard,
            disabled: controlsDisabled,
            onPress: () => {
              typing.blur()
              setShowTextBox(!showTextBox)
            }
          }
        ]}
        onClose={() => setShowMenu(false)}
      >
        <MobileBrowserPointerModifiers
          disabled={controlsDisabled}
          selectedModifiers={pointerModifiers}
          onToggle={togglePointerModifier}
        />
      </ActionSheetModal>
    </View>
  )
}
