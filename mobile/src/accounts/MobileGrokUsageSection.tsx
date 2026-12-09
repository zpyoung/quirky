import { Text, View } from 'react-native'
import {
  getUsageBarState,
  getWindowResetLabel,
  hasActiveProviderUsage,
  type ProviderRateLimits,
  UsageBar
} from '../components/AccountUsage'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { styles } from './mobile-accounts-screen-styles'

export function MobileGrokUsageSection({
  limits,
  now
}: {
  limits: ProviderRateLimits
  now: number
}) {
  useMobileColorScheme()
  if (!hasActiveProviderUsage(limits) && limits.status !== 'error') {
    return null
  }
  const window = limits.weekly ? 'weekly' : 'monthly'
  const usage = getUsageBarState(limits, window)
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionHeading}>Grok (xAI)</Text>
      </View>
      <View style={styles.card}>
        <View style={styles.row}>
          <View style={styles.rowMain}>
            <Text style={styles.rowTitle}>Grok CLI</Text>
            {limits[window] ? (
              <View style={styles.usageRow}>
                <UsageBar
                  label={window === 'weekly' ? '7d' : 'Monthly'}
                  usedPercent={usage.usedPercent}
                  loading={usage.loading}
                  unavailable={usage.unavailable}
                  resetText={getWindowResetLabel(limits, window, now)}
                />
              </View>
            ) : null}
            {limits.error ? <Text style={styles.errorText}>{limits.error}</Text> : null}
          </View>
        </View>
      </View>
    </View>
  )
}
