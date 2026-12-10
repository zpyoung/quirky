import { useMemo, useState } from 'react'
import { FlatList, Pressable, Text, TextInput } from 'react-native'
import type { MobileDiffReviewQueueItem } from '../session/mobile-diff-review-queue'
import { mobileReviewScopeLabel } from '../session/mobile-diff-review-screen-model'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { mobileDiffReviewStyles as styles } from './mobile-diff-review-screen-styles'

export function MobileDiffReviewFilePicker({
  items,
  onSelect
}: {
  items: MobileDiffReviewQueueItem[]
  onSelect: (index: number) => void
}) {
  useMobileColorScheme()
  const [query, setQuery] = useState('')
  const visible = useMemo(() => {
    const match = query.trim().toLowerCase()
    return items.flatMap((item, index) =>
      !match || item.filePath.toLowerCase().includes(match) ? [{ item, index }] : []
    )
  }, [items, query])
  return (
    <>
      <Text style={styles.drawerTitle}>Jump to file</Text>
      <TextInput
        style={styles.composerInput}
        value={query}
        onChangeText={setQuery}
        placeholder="Search changed files"
        placeholderTextColor={colors.textMuted}
        accessibilityLabel="Search changed files"
      />
      <FlatList
        data={visible}
        style={{ maxHeight: 320 }}
        keyboardShouldPersistTaps="handled"
        keyExtractor={({ item }) => item.key}
        ListEmptyComponent={<Text style={styles.drawerSubtitle}>No matching files</Text>}
        renderItem={({ item: { item, index } }) => (
          <Pressable
            style={styles.fileNote}
            accessibilityRole="button"
            onPress={() => onSelect(index)}
          >
            <Text style={styles.fileNoteText}>{item.filePath}</Text>
            <Text style={styles.fileMeta}>
              {mobileReviewScopeLabel(item)}
              {item.isReviewed ? ' · Viewed' : ''}
            </Text>
          </Pressable>
        )}
      />
    </>
  )
}
