import { Pressable, Text, View } from 'react-native'
import { useClipboardWriter } from '../platform/clipboard'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

export function DocumentEditDraftOffer({
  content,
  canRestore,
  onRestore,
  onDiscard
}: {
  content: string
  canRestore: boolean
  onRestore: () => void
  onDiscard: () => void
}) {
  useMobileColorScheme()
  const clipboard = useClipboardWriter()
  return (
    <View style={styles.row}>
      <Text style={styles.label}>
        {canRestore ? 'Unsaved edits found' : 'Saved edits are available to copy'}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={
          canRestore
            ? onRestore
            : () => {
                void clipboard.writeText(content).catch(() => undefined)
              }
        }
      >
        <Text style={styles.action}>{canRestore ? 'Restore' : 'Copy'}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={onDiscard}>
        <Text style={styles.action}>Discard</Text>
      </Pressable>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: spacing.md,
    gap: spacing.md,
    backgroundColor: colors.bgPanel,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  label: { flex: 1, color: colors.textMuted },
  action: { color: colors.textPrimary, paddingVertical: spacing.sm }
}))
