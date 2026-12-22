import {
  View,
  Text,
  ActivityIndicator,
  colors,
  Pressable,
  Check
} from './mobile-tasks-dependencies'
import { styles } from './mobile-tasks-legacy-styles'

/** Toggleable suggestions loaded from a host, with their loading, failed and empty states. */
export function SuggestionChips({
  loading,
  loadingText,
  error,
  empty,
  emptyText,
  chips
}: {
  loading: boolean
  loadingText: string
  error: string | null | undefined
  empty: boolean
  emptyText: string
  chips: { label: string; selected: boolean; disabled: boolean; onPress: () => void }[]
}) {
  if (loading) {
    return (
      <View style={styles.detailLoadingInline}>
        <ActivityIndicator size="small" color={colors.textSecondary} />
        <Text style={styles.detailMuted}>{loadingText}</Text>
      </View>
    )
  }
  if (error) {
    return <Text style={styles.detailError}>{error}</Text>
  }
  if (empty) {
    return <Text style={styles.detailMuted}>{emptyText}</Text>
  }
  return (
    <View style={styles.chipRow}>
      {chips.map(({ label, selected, disabled, onPress }) => (
        <Pressable
          key={label}
          style={[styles.detailChip, selected ? styles.detailChipSelected : undefined]}
          disabled={disabled}
          onPress={onPress}
        >
          <View style={styles.issueTypeChipContent}>
            {selected ? <Check size={12} color={colors.accent} /> : null}
            <Text style={styles.detailChipText}>{label}</Text>
          </View>
        </Pressable>
      ))}
    </View>
  )
}
