import { useContext, type RefObject } from 'react'
import { View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { DictationTailClippedText } from './DictationTailClippedText'
import { MobileDictationLiveContext } from './mobile-dictation-live-context'
import {
  MobileDictationCancelButton,
  MobileDictationFailureNote,
  MobileDictationFinishingNote,
  MobileDictationRecordingMeter
} from './MobileDictationLiveControls'
import {
  mobileDictationStatusTitle,
  type MobileDictationStatusFlags
} from './MobileDictationStatusAnnouncement'

// Covers the buffered command field while dictating or holding a failed recording, keeping the dock height fixed.
export function MobileTerminalCommandDictationOverlay({
  dictation,
  cancelRef,
  heard,
  insetRight = spacing.sm
}: {
  readonly dictation: MobileDictationStatusFlags
  readonly cancelRef: RefObject<View | null>
  readonly heard: string
  readonly insetRight?: number
}): React.JSX.Element | null {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const live = useContext(MobileDictationLiveContext)
  if (live?.failureReason != null) {
    return (
      <View style={[styles.overlay, { right: insetRight }]} pointerEvents="box-none">
        <MobileDictationCancelButton onCancel={live.cancel} compact discards />
        <View style={styles.line} pointerEvents="none">
          <MobileDictationFailureNote reason={live.failureReason} compact />
        </View>
      </View>
    )
  }
  const title = mobileDictationStatusTitle(dictation, t)
  if (!title) {
    return null
  }
  return (
    <View style={[styles.overlay, { right: insetRight }]} pointerEvents="box-none">
      {live ? (
        <MobileDictationCancelButton onCancel={live.cancel} targetRef={cancelRef} compact />
      ) : null}
      <View style={styles.line} pointerEvents="none">
        <View style={styles.detailLine}>
          <DictationTailClippedText style={heard ? [styles.detail, styles.heard] : styles.detail}>
            {heard || title}
          </DictationTailClippedText>
        </View>
        {live === null ? null : dictation.isRecording ? (
          <MobileDictationRecordingMeter
            meter={live.meter}
            engine={live.engine}
            computerName={live.computerName}
            dotSize={3.5}
          />
        ) : dictation.isProcessing ? (
          <MobileDictationFinishingNote engine={live.engine} computerName={live.computerName} />
        ) : null}
      </View>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: 2,
    paddingRight: spacing.sm,
    borderRadius: radii.input,
    backgroundColor: colors.bgRaised
  },
  line: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  detailLine: {
    flex: 1,
    minWidth: 0
  },
  detail: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    fontFamily: typography.monoFamily
  },
  heard: {
    color: colors.textPrimary
  }
}))
