import { Pressable, Text, View, type LayoutChangeEvent } from 'react-native'
import { CircleCheck, CircleX } from 'lucide-react-native'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { itemTitle, originParts, waitLabel } from './needs-you-item-text'
import { needsYouSourceTarget, type NeedsYouSourceTarget } from './needs-you-source-target'
import { needsYouStyles as styles } from './needs-you-styles'
import type { NeedsYouItemRow } from './needs-you-view'

const FAILED_KINDS = new Set(['failed', 'ci-failing'])

/** One update: what happened, where, and Done. */
export function NeedsYouUpdateRow({
  row,
  now,
  showHost,
  focused,
  onDone,
  onOpenSource,
  onLayoutY
}: {
  row: NeedsYouItemRow
  now: number
  showHost: boolean
  focused: boolean
  onDone: (row: NeedsYouItemRow) => void
  onOpenSource: (target: NeedsYouSourceTarget) => void
  onLayoutY: (y: number) => void
}) {
  useMobileColorScheme()
  const { item } = row
  const target = needsYouSourceTarget(row)
  const failed = FAILED_KINDS.has(item.kind)
  const Glyph = failed ? CircleX : CircleCheck
  const where = [
    showHost ? row.hostLabel : null,
    ...originParts(item),
    waitLabel(item.waitStartAt, now)
  ]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ')

  return (
    <View
      testID="needs-you-update-row"
      style={[styles.update, focused && styles.stripFocused]}
      onLayout={(event: LayoutChangeEvent) => onLayoutY(event.nativeEvent.layout.y)}
    >
      <Glyph size={20} color={failed ? colors.statusRed : colors.statusGreen} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={itemTitle(item)}
        disabled={target === null}
        style={styles.updateText}
        onPress={() => target !== null && onOpenSource(target)}
      >
        <Text style={styles.title}>{itemTitle(item)}</Text>
        <Text style={styles.origin}>{where}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Done with ${itemTitle(item)}`}
        style={styles.textButton}
        onPress={() => onDone(row)}
      >
        <Text style={styles.textButtonLabel}>Done</Text>
      </Pressable>
    </View>
  )
}
