import { Pressable, View } from 'react-native'
import { Check } from 'lucide-react-native'
import {
  WORKTREE_TAG_COLORS,
  type WorktreeTagColor
} from '../../../src/shared/worktree-tags/worktree-tag-types'
import { colors, spacing, tagDotColor } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

const COLOR_LABELS: Record<WorktreeTagColor, string> = {
  red: 'Red',
  orange: 'Orange',
  amber: 'Amber',
  green: 'Green',
  teal: 'Teal',
  blue: 'Blue',
  purple: 'Purple',
  pink: 'Pink'
}

export function tagColorLabel(color: WorktreeTagColor | null): string {
  return color ? COLOR_LABELS[color] : 'Grey'
}

const SWATCHES: readonly (WorktreeTagColor | null)[] = [null, ...WORKTREE_TAG_COLORS]

/** Grey plus the desktop's eight tag colors; a check marks the chosen one. */
export function TagSwatchRow({
  value,
  onChange
}: {
  value: WorktreeTagColor | null
  onChange: (color: WorktreeTagColor | null) => void
}) {
  useMobileColorScheme()
  return (
    <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel="Tag color">
      {SWATCHES.map((color) => (
        <Pressable
          key={color ?? 'grey'}
          style={styles.target}
          accessibilityRole="radio"
          accessibilityLabel={tagColorLabel(color)}
          accessibilityState={{ checked: color === value }}
          onPress={() => onChange(color)}
        >
          <View style={[styles.swatch, { backgroundColor: tagDotColor(color) }]}>
            {color === value ? <Check size={14} color={colors.bgBase} /> : null}
          </View>
        </Pressable>
      ))}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.sm
  },
  // The swatch is smaller than the 36pt it answers to.
  target: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  swatch: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
