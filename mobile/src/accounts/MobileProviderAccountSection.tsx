import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { styles } from './mobile-accounts-screen-styles'

type AccountRow = { id: string | null; label: string }

export function MobileProviderAccountSection({
  title,
  accounts,
  activeAccountId,
  busyAccountKey,
  disabled,
  onSelect
}: {
  title: string
  accounts: readonly AccountRow[]
  activeAccountId: string | null
  busyAccountKey: string | null
  disabled: boolean
  onSelect: (accountId: string | null) => void
}) {
  useMobileColorScheme()
  if (accounts.length === 0) {
    return null
  }
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionHeading}>{title}</Text>
      </View>
      <View style={styles.card}>
        {accounts.map(({ id, label }, index) => {
          const active = id === activeAccountId
          const key = `${title}:${id ?? 'default'}`
          return (
            <View key={key}>
              {index > 0 ? <View style={styles.separator} /> : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ selected: active, disabled: disabled || active }}
                disabled={disabled || active}
                onPress={() => onSelect(id)}
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              >
                <View style={styles.rowMain}>
                  <Text style={styles.rowTitle} numberOfLines={1} ellipsizeMode="middle">
                    {label}
                  </Text>
                </View>
                <View style={styles.rowTrailing}>
                  {active ? (
                    <Check size={16} color={colors.accent} />
                  ) : busyAccountKey === key ? (
                    <ActivityIndicator size="small" color={colors.textSecondary} />
                  ) : null}
                </View>
              </Pressable>
            </View>
          )
        })}
      </View>
    </View>
  )
}
