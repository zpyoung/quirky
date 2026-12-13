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
import { mobileMercuryProfileSetPaused, mobileMercuryProfilesList } from './mobile-bot-operations'

type Profile = { paused: boolean; readiness: { state: 'ready' | 'blocked'; reason?: string } }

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
  error: { fontSize: typography.metaSize, color: colors.statusRed }
}))
