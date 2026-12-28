import type { ReactNode } from 'react'
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native'
import { Check } from 'lucide-react-native'

import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobilePaletteKey } from '../theme/use-mobile-color-scheme'

export type PickerListItem = { id: string; label: string; detail?: string }

type Props<T extends PickerListItem> = {
  title: string
  items: T[]
  selectedId: string
  onSelect: (item: T) => void
  renderIcon?: (item: T) => ReactNode
  maxHeight?: number
}

/** The picker list on its own, so a caller that already owns a sheet or an inline
 *  panel can render the same header, rows and selected check without the drawer. */
export function PickerListContent<T extends PickerListItem>({
  title,
  items,
  selectedId,
  onSelect,
  renderIcon,
  maxHeight
}: Props<T>) {
  const paletteKey = useMobilePaletteKey()
  return (
    <View>
      <View style={styles.header}>
        <Text style={styles.title}>{title}</Text>
      </View>
      <FlatList
        data={items}
        extraData={paletteKey}
        keyExtractor={(item) => item.id}
        style={[styles.group, { maxHeight }]}
        contentContainerStyle={items.length === 0 ? styles.emptyContent : undefined}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        ItemSeparatorComponent={PickerSeparator}
        renderItem={({ item }) => {
          const selected = item.id === selectedId
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected }}
              style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}
              onPress={() => onSelect(item)}
            >
              {renderIcon?.(item)}
              <View style={styles.itemCopy}>
                <Text
                  style={[styles.itemText, selected && styles.itemTextSelected]}
                  numberOfLines={1}
                >
                  {item.label}
                </Text>
                {item.detail ? (
                  <Text style={styles.itemDetail} numberOfLines={1}>
                    {item.detail}
                  </Text>
                ) : null}
              </View>
              {selected && <Check size={14} color={colors.textPrimary} />}
            </Pressable>
          )
        }}
      />
    </View>
  )
}

function PickerSeparator() {
  useMobilePaletteKey()
  return <View style={styles.separator} />
}

const styles = themedStyleSheet(() => ({
  header: {
    paddingHorizontal: spacing.xs,
    paddingBottom: spacing.sm
  },
  title: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.textMuted
  },
  group: {
    backgroundColor: colors.bgPanel,
    borderRadius: 12,
    overflow: 'hidden',
    flexGrow: 0
  },
  emptyContent: {
    minHeight: spacing.xl
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginHorizontal: spacing.md
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md + 2
  },
  itemPressed: {
    backgroundColor: colors.bgRaised
  },
  itemText: {
    fontSize: typography.bodySize,
    color: colors.textPrimary
  },
  itemCopy: {
    flex: 1,
    minWidth: 0
  },
  itemDetail: {
    fontSize: typography.metaSize,
    color: colors.textMuted,
    marginTop: 1
  },
  itemTextSelected: {
    fontWeight: '600'
  }
}))
