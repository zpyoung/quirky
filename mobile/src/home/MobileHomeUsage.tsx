import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import {
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../src/shared/usage-percentage-display'
import { UsageBar, type AccountsSnapshot, type RateLimitWindow } from '../components/AccountUsage'
import { MobileSegmentedControl } from '../components/MobileSegmentedControl'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { HomeStatsSummary } from '../stats/home-stats-total'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { HostProfile } from '../transport/types'
import { HOME_USAGE_PROVIDERS, showsHomeProviderUsage } from './home-usage-providers'

const DISPLAY_KEY = 'quirky.mobile.usage-percentage-display'
const DISPLAY_OPTIONS = [
  { value: 'used', label: 'Used' },
  { value: 'remaining', label: 'Remaining' }
] as const

function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) {
    return `${Math.floor(hours / 24)}d ${hours % 24}h`
  }
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`
}

function windowLabel(window: RateLimitWindow): string {
  const minutes = window.windowMinutes
  if (minutes % 1440 === 0) {
    return `${minutes / 1440}d`
  }
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`
}

export function MobileHomeUsage({
  accountsHosts,
  stats,
  statsLastKnown,
  onOpenAccounts
}: {
  accountsHosts: readonly { host: HostProfile; snapshot: AccountsSnapshot }[]
  stats: HomeStatsSummary | null
  statsLastKnown: boolean
  onOpenAccounts: (hostId: string) => void
}) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const [display, setDisplay] = useState<UsagePercentageDisplay>('used')
  const touched = useRef(false)
  useEffect(() => {
    let active = true
    void AsyncStorage.getItem(DISPLAY_KEY)
      .then((value) => {
        if (active && !touched.current) {
          setDisplay(normalizeUsagePercentageDisplay(value))
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  function selectDisplay(value: UsagePercentageDisplay) {
    touched.current = true
    setDisplay(value)
    void AsyncStorage.setItem(DISPLAY_KEY, value).catch(() => {})
  }

  return (
    <View style={styles.content}>
      {stats ? (
        <>
          <Text style={styles.heading}>{statsLastKnown ? 'Last known activity' : 'Activity'}</Text>
          <View style={styles.group}>
            <UsageSummary
              label="Agents spawned"
              value={stats.totalAgentsSpawned.toLocaleString()}
            />
            <UsageSummary label="Agent time" value={formatDuration(stats.totalAgentTimeMs)} />
            <UsageSummary label="PRs created" value={stats.totalPRsCreated.toLocaleString()} />
          </View>
        </>
      ) : null}
      <Text style={styles.heading}>Agent usage</Text>
      {accountsHosts.length === 0 ? (
        <Text style={styles.subtitle}>
          Connect to a computer with agent usage data to see it here.
        </Text>
      ) : (
        <>
          <MobileSegmentedControl
            segments={DISPLAY_OPTIONS.map(({ value, label }) => ({
              value,
              label: t(`settings.appearance.usage.${value}`, label)
            }))}
            selected={display}
            onSelect={selectDisplay}
          />
          {accountsHosts.map(({ host, snapshot }) => (
            <View key={host.id} style={styles.group}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Open accounts on ${host.name}`}
                onPress={() => onOpenAccounts(host.id)}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              >
                <Text style={styles.title}>{host.name}</Text>
                <ChevronRight size={16} color={colors.textMuted} />
              </Pressable>
              {HOME_USAGE_PROVIDERS.map((provider) => {
                if (!showsHomeProviderUsage(snapshot, provider)) {
                  return null
                }
                const limits = snapshot.rateLimits[provider.key]
                const buckets = limits?.buckets ?? []
                const windows = [
                  limits?.session,
                  limits?.weekly,
                  limits?.fableWeekly,
                  limits?.monthly
                ]
                return (
                  <View key={provider.key} style={styles.provider}>
                    <Text style={styles.title}>{provider.label}</Text>
                    {windows.map((window, index) =>
                      window ? (
                        <View key={index} style={styles.bar}>
                          {index === 2 ? <Text style={styles.subtitle}>Fable</Text> : null}
                          <UsageBar
                            label={windowLabel(window)}
                            usedPercent={window.usedPercent}
                            unavailable={false}
                            display={display}
                          />
                        </View>
                      ) : null
                    )}
                    {buckets.map((bucket, index) => (
                      <View key={`${bucket.name}:${index}`} style={styles.bar}>
                        <Text style={styles.subtitle}>{bucket.name}</Text>
                        <UsageBar
                          label={windowLabel(bucket)}
                          usedPercent={bucket.usedPercent}
                          unavailable={false}
                          display={display}
                        />
                      </View>
                    ))}
                    {windows.every((window) => window == null) && buckets.length === 0 ? (
                      <Text style={styles.subtitle}>
                        {limits?.status === 'fetching' ? 'Loading usage…' : 'Usage unavailable'}
                      </Text>
                    ) : null}
                  </View>
                )
              })}
            </View>
          ))}
        </>
      )}
    </View>
  )
}

function UsageSummary({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.subtitle}>{label}</Text>
      <Text style={styles.title}>{value}</Text>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  content: { gap: spacing.sm },
  heading: { fontSize: typography.bodySize, color: colors.textSecondary, fontWeight: '600' },
  group: {
    backgroundColor: colors.bgPanel,
    borderRadius: radii.card,
    overflow: 'hidden',
    marginBottom: spacing.sm
  },
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md
  },
  pressed: { backgroundColor: colors.bgRaised },
  title: { fontSize: typography.bodySize, color: colors.textPrimary, fontWeight: '600' },
  subtitle: { fontSize: typography.metaSize, color: colors.textSecondary },
  provider: {
    padding: spacing.md,
    gap: spacing.xs,
    borderTopWidth: 1,
    borderColor: colors.borderSubtle
  },
  bar: { gap: 2 }
}))
