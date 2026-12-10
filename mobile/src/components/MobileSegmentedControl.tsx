import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

export type MobileSegment<Value extends string> = {
  value: Value
  label: string
  /** Drawn in the muted text color but still selectable, for a de-emphasized option. */
  muted?: boolean
  /** Draws a dot after the label for a segment with something waiting on the user. */
  attention?: boolean
}

type Props<Value extends string> = {
  segments: readonly MobileSegment<Value>[]
  /** A value outside the segments selects none, e.g. one a newer host sent. */
  selected: string | undefined
  onSelect: (value: Value) => void
  /** Prefixes each segment's testID with this, then the segment's value. */
  testIDPrefix?: string
  /** Segments share the full width instead of sizing to their labels. */
  fill?: boolean
  /** The track; its default color suits a panel-colored row. */
  style?: StyleProp<ViewStyle>
  /** Shown but not pickable, e.g. while the value it sets is locked. */
  disabled?: boolean
}

/** A pick-one pill control; each segment reads as a radio button. */
export function MobileSegmentedControl<Value extends string>(props: Props<Value>) {
  useMobileColorScheme()
  return (
    <View
      style={[styles.segmented, props.style, props.disabled && styles.disabled]}
      accessibilityRole="radiogroup"
    >
      {props.segments.map((segment) => {
        const active = segment.value === props.selected
        return (
          <Pressable
            key={segment.value}
            accessibilityRole="radio"
            aria-checked={active}
            accessibilityState={{ disabled: props.disabled === true }}
            disabled={props.disabled}
            accessibilityLabel={
              segment.attention ? `${segment.label}, has a question` : segment.label
            }
            testID={props.testIDPrefix ? `${props.testIDPrefix}${segment.value}` : undefined}
            onPress={() => props.onSelect(segment.value)}
            style={[
              styles.segment,
              props.fill && styles.segmentFill,
              active && styles.segmentActive
            ]}
          >
            <Text
              style={[
                styles.segmentText,
                segment.muted && styles.segmentTextMuted,
                active && styles.segmentTextActive
              ]}
              numberOfLines={1}
            >
              {segment.label}
            </Text>
            {segment.attention ? <View style={styles.attentionDot} /> : null}
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  segmented: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.bgBase,
    borderRadius: radii.button,
    padding: 2
  },
  segment: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radii.button - 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  attentionDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.statusAmber
  },
  segmentFill: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs
  },
  segmentActive: { backgroundColor: colors.bgRaised },
  disabled: { opacity: 0.5 },
  segmentText: { fontSize: typography.metaSize, color: colors.textSecondary, fontWeight: '600' },
  segmentTextMuted: { color: colors.textMuted },
  segmentTextActive: { color: colors.textPrimary }
}))
