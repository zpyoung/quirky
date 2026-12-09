import { useContext, type RefObject } from 'react'
import {
  ActivityIndicator,
  Pressable,
  type View,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { ImagePlus } from 'lucide-react-native'
import { dictationControlsCopy } from '../dictation/mobile-dictation-controls-copy'
import { MobileDictationLiveContext } from '../dictation/mobile-dictation-live-context'
import {
  MobileDictationMicIcon,
  MobileDictationRetryButton
} from '../dictation/MobileDictationLiveControls'
import { useMobileDictationCancelDrop } from '../dictation/use-mobile-dictation-cancel-drop'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { keepHeldPressThroughLongPress } from './held-press-long-press'

type DictationState = {
  readonly isStarting: boolean
  readonly isRecording: boolean
  readonly isProcessing: boolean
}

type MobileTerminalInputActionsProps = {
  readonly canSend: boolean
  readonly isAttaching: boolean
  readonly dictation: DictationState
  readonly dictationMode: string | undefined
  readonly dictationEnabled?: boolean
  readonly dictationCancelRef?: RefObject<View | null>
  readonly buttonStyle: StyleProp<ViewStyle>
  readonly activeButtonStyle: StyleProp<ViewStyle>
  readonly disabledButtonStyle: StyleProp<ViewStyle>
  readonly onAttachImage: () => void
  readonly onAttachFile: () => void
  readonly onDictationToggle: () => void
  readonly onDictationPressIn: () => void
  readonly onDictationPressOut: () => void
  readonly onDictationCancel: () => void
}

// Image + mic peer actions shared by the live and buffered input bars so both
// surfaces offer identical multimodal entry points (and the JSX lives once).
export function MobileTerminalInputActions({
  canSend,
  isAttaching,
  dictation,
  dictationMode,
  dictationEnabled = true,
  dictationCancelRef,
  buttonStyle,
  activeButtonStyle,
  disabledButtonStyle,
  onAttachImage,
  onAttachFile,
  onDictationToggle,
  onDictationPressIn,
  onDictationPressOut,
  onDictationCancel
}: MobileTerminalInputActionsProps) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const live = useContext(MobileDictationLiveContext)
  const release = useMobileDictationCancelDrop(
    dictationCancelRef,
    onDictationCancel,
    onDictationPressOut
  )
  const dictationActive = dictation.isStarting || dictation.isRecording
  const dictating = dictationActive || dictation.isProcessing
  const failureReason = live?.failureReason ?? null
  // Dictation outlives a reconnect, so its stop and cancel must too; only starting needs the connection.
  const micDisabled = !canSend && !dictating
  return (
    <>
      <Pressable
        style={[
          buttonStyle,
          (!canSend || isAttaching || dictating || failureReason !== null) && disabledButtonStyle
        ]}
        disabled={!canSend || isAttaching || dictating || failureReason !== null}
        // Tap opens the photo library; long-press picks a file. Uploads via host
        // RPC so SSH/remote sessions attach the same as local ones.
        onPress={onAttachImage}
        onLongPress={onAttachFile}
        delayLongPress={350}
        accessibilityLabel={isAttaching ? 'Sending image' : 'Attach a photo'}
        accessibilityHint="Long press to attach a file instead"
      >
        {isAttaching ? (
          <ActivityIndicator size="small" color={colors.textSecondary} />
        ) : (
          <ImagePlus size={17} color={colors.textSecondary} strokeWidth={2.4} />
        )}
      </Pressable>
      {failureReason !== null && live ? (
        <MobileDictationRetryButton onRetry={live.retry} labelled={false} />
      ) : dictationEnabled || dictating ? (
        <Pressable
          style={[
            buttonStyle,
            dictationActive && activeButtonStyle,
            micDisabled && disabledButtonStyle
          ]}
          disabled={micDisabled}
          onPress={dictationMode === 'toggle' ? onDictationToggle : undefined}
          onPressIn={dictationMode === 'hold' ? onDictationPressIn : undefined}
          onPressOut={
            dictationMode === 'hold'
              ? dictationCancelRef
                ? release
                : onDictationPressOut
              : undefined
          }
          onLongPress={
            dictationMode === 'toggle'
              ? () => {
                  if (dictating) {
                    onDictationCancel()
                  }
                }
              : keepHeldPressThroughLongPress
          }
          accessibilityRole="button"
          aria-busy={dictation.isStarting || dictation.isProcessing}
          accessibilityLabel={dictationControlsCopy.mic(
            {
              starting: dictation.isStarting,
              active: dictationActive,
              processing: dictation.isProcessing
            },
            t
          )}
        >
          <MobileDictationMicIcon
            active={dictationActive}
            processing={dictation.isProcessing}
            micSize={17}
            micStroke={2.4}
          />
        </Pressable>
      ) : null}
    </>
  )
}
