import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import {
  MERCURY_PROFILE_BLOCK_VALUES,
  mercuryBlockText,
  type MercuryProfileBlock
} from '../../../src/shared/mercury-profiles'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import { useMercuryProfilesHost } from './bot-hosts'
import {
  mobileMercuryProfileSetPaused,
  mobileMercuryProfilesList,
  mobileMercurySpendSummary
} from './mobile-bot-operations'

type Profile = {
  profileKey: string
  paused: boolean
  readiness: { state: 'ready' | 'blocked'; reason?: string }
}

type SpendPeriod = {
  period: 'day' | 'week' | 'month'
  limitMicros: number | null
  projectedMicros: number
  uncertainCalls: number
}

const PERIOD_LABELS: Record<SpendPeriod['period'], string> = {
  day: 'Today',
  week: 'This week',
  month: 'This month'
}

function dollars(micros: number): string {
  return '$' + (micros / 1_000_000).toFixed(2)
}

/** The periods that carry a limit, as one line; estimates only, never Anthropic's bill. */
function spendLine(periods: readonly SpendPeriod[]): string | null {
  const limited = periods.filter((period) => period.limitMicros !== null)
  if (limited.length === 0) {
    return null
  }
  return limited
    .map(
      (period) =>
        PERIOD_LABELS[period.period] +
        ' ' +
        dollars(period.projectedMicros) +
        ' of ' +
        dollars(period.limitMicros ?? 0)
    )
    .join(' · ')
}

function blockText(reason: string | undefined): string {
  const known = MERCURY_PROFILE_BLOCK_VALUES.find(
    (value): value is MercuryProfileBlock => value === reason
  )
  return known ? mercuryBlockText(known) : 'Mercury is not running this bot now.'
}

/** A Mercury bot's readiness and its pause switch. Keys, consent and resets stay on the computer. */
export function MobileMercuryProfile({
  hostId,
  client,
  connected,
  botId
}: {
  hostId: string
  client: RpcClient | null
  connected: boolean
  botId: string
}) {
  const served = useMercuryProfilesHost(hostId)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [spend, setSpend] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const read = useCallback(async () => {
    if (client === null || !connected || !served) {
      return
    }
    try {
      const { profiles } = mobileMercuryProfilesList.interpret(
        await mobileMercuryProfilesList.request(client, {})
      )
      const own = profiles.find((entry) => entry.role === 'bot' && entry.botId === botId)
      setProfile(own && own.engine === 'mercury' ? own : null)
      if (own) {
        // a host that predates metering has no summary, and then no line is shown
        const summary = await mobileMercurySpendSummary
          .request(client, {})
          .then((reply) => mobileMercurySpendSummary.interpret(reply))
          .catch(() => null)
        const periods = summary?.profiles.find((entry) => entry.profileKey === own.profileKey)
        setSpend(periods ? spendLine(periods.periods) : null)
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Could not read this bot’s Mercury profile.'
      )
    }
  }, [botId, client, connected, served])
  useEffect(() => {
    void read()
  }, [read])
  if (!profile) {
    return null
  }
  const toggle = async () => {
    if (client === null || busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      setProfile(
        mobileMercuryProfileSetPaused.interpret(
          await mobileMercuryProfileSetPaused.request(client, {
            target: { role: 'bot', botId },
            paused: !profile.paused
          })
        )
      )
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not change this profile.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <View style={styles.row} testID="mobile-mercury-profile">
      <Text style={styles.text}>
        {profile.readiness.state === 'ready'
          ? 'Mercury · Ready'
          : `Mercury · ${blockText(profile.readiness.reason)}`}
      </Text>
      {spend ? (
        <Text style={styles.meta} testID="mobile-mercury-spend">
          {'Estimated spend: ' + spend}
        </Text>
      ) : null}
      <NeedsYouButton
        label={profile.paused ? 'Resume' : 'Pause'}
        disabled={!connected || busy}
        onPress={() => void toggle()}
      />
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  row: { gap: spacing.sm, padding: spacing.md, backgroundColor: colors.bgPanel },
  text: { fontSize: typography.bodySize, color: colors.textPrimary },
  meta: { fontSize: typography.metaSize, color: colors.textSecondary },
  error: { fontSize: typography.metaSize, color: colors.statusRed }
}))
