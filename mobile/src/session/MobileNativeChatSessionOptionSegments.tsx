import { Text, View } from 'react-native'
import { MobileSegmentedControl } from '../components/MobileSegmentedControl'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../src/shared/native-chat-session-options'
import { effortPresentation, effortShortLabel } from '../../../src/shared/native-chat-picker-rules'
import { SessionOptionCaption } from './MobileNativeChatSessionOptionRows'

const NO_CAPTIONS: readonly string[] = []

/** An effort-like choice the model drawer can show in place, as one segmented control. */
export function showsSessionOptionAsSegments(descriptor: SessionOptionDescriptor): boolean {
  return descriptor.category === 'thought_level' && effortPresentation(descriptor) === 'segmented'
}

/** `captions` stack under the control, e.g. a lock reason or the effort carry-over notice. */
export function SessionOptionSegments({
  descriptor,
  disabled,
  captions = NO_CAPTIONS,
  onSetOption
}: {
  descriptor: SessionOptionDescriptor
  disabled: boolean
  captions?: readonly string[]
  onSetOption: (value: SessionOptionValue) => void
}): React.JSX.Element | null {
  useMobileColorScheme()
  if (descriptor.kind.type !== 'select') {
    return null
  }
  const { choices, currentValue } = descriptor.kind
  return (
    <View style={styles.block}>
      <Text style={styles.label}>{descriptor.label}</Text>
      <MobileSegmentedControl
        segments={choices.map((choice) => ({
          value: choice.value,
          label: descriptor.id === 'effort' ? effortShortLabel(choice) : choice.label
        }))}
        // An unknown value marks nothing, rather than reading as a confirmed choice.
        selected={descriptor.valueSource === 'unknown' ? undefined : currentValue}
        onSelect={onSetOption}
        fill
        disabled={disabled || !descriptor.settable}
      />
      {captions.map((caption) => (
        <SessionOptionCaption key={caption}>{caption}</SessionOptionCaption>
      ))}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  block: {
    marginTop: spacing.md
  },
  label: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.xs,
    paddingBottom: 6
  }
}))
