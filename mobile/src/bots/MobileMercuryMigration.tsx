import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { z } from 'zod'
import {
  MERCURY_MIGRATION_BLOCK_VALUES,
  mercuryMigrationBlockText
} from '../../../src/shared/mercury-migration'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import { useMercuryMigrationHost } from './bot-hosts'
import {
  mobileMercuryMigrationDecline,
  mobileMercuryMigrationRollback,
  mobileMercuryMigrationStatus,
  type MobileMercuryMigrationStatus as Status
} from './mobile-bot-operations'

const knownBlock = z.enum(MERCURY_MIGRATION_BLOCK_VALUES)

function stateText(status: Status): string {
  const onMercury = status.slots.filter((slot) => slot.engine === 'mercury').length
  if (status.lastRun?.phase === 'interrupted') {
    return mercuryMigrationBlockText('run-interrupted')
  }
  switch (status.decision) {
    case 'migrated':
      return `${onMercury} of ${status.slots.length} run on Mercury.`
    case 'declined':
      return 'You chose to keep Claude.'
    case 'rolled-back':
      return 'You moved back to Claude. Mercury stores stay on the Mac.'
    case 'undecided':
      return status.offer
        ? 'Mercury is ready to review. Move to it from Quirky on your computer.'
        : 'The avatar and bots run on Claude.'
  }
}

/**
 * Where this host's move to Mercury stands, read from the phone. The phone may keep Claude or move
 * everything back; moving to Mercury, keys and consent stay on the computer.
 */
export function MobileMercuryMigration({
  hostId,
  client,
  connected
}: {
  hostId: string
  client: RpcClient | null
  connected: boolean
}) {
  const served = useMercuryMigrationHost(hostId)
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const read = useCallback(async () => {
    if (client === null || !connected || !served) {
      return
    }
    try {
      setStatus(
        mobileMercuryMigrationStatus.interpret(
          await mobileMercuryMigrationStatus.request(client, {})
        )
      )
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not read the Mercury migration.')
    }
  }, [client, connected, served])
  useEffect(() => {
    void read()
  }, [read])
  if (!status) {
    return null
  }
  const onMercury = status.slots.some((slot) => slot.engine === 'mercury')
  const interrupted = status.lastRun?.phase === 'interrupted'
  const act = async (kind: 'decline' | 'rollback') => {
    if (client === null || busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      setStatus(
        kind === 'decline'
          ? mobileMercuryMigrationDecline.interpret(
              await mobileMercuryMigrationDecline.request(client, {})
            )
          : mobileMercuryMigrationRollback.interpret(
              await mobileMercuryMigrationRollback.request(client, { stopRunning: false })
            )
      )
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not change the migration.')
    } finally {
      setBusy(false)
    }
  }
  const blockers = status.blockers.flatMap((block) => {
    const known = knownBlock.safeParse(block)
    return known.success && known.data !== 'run-interrupted' ? [known.data] : []
  })
  return (
    <View style={styles.row} testID="mobile-mercury-migration">
      <Text style={styles.text}>{stateText(status)}</Text>
      {blockers.map((block) => (
        <Text key={block} style={styles.meta}>
          {mercuryMigrationBlockText(block)}
        </Text>
      ))}
      {status.offer ? (
        <NeedsYouButton
          label="Keep Claude"
          disabled={!connected || busy}
          onPress={() => void act('decline')}
        />
      ) : null}
      {onMercury || interrupted ? (
        <NeedsYouButton
          label="Move back to Claude"
          disabled={!connected || busy}
          onPress={() => void act('rollback')}
        />
      ) : null}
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
