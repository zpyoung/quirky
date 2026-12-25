import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { z } from 'zod'
import {
  MERCURY_MIGRATION_BLOCK_VALUES,
  mercuryMigrationBlockText
} from '../../../src/shared/mercury-migration'
import {
  MERCURY_PROFILE_BLOCK_VALUES,
  MERCURY_TRIGGER_BLOCK_VALUES,
  mercuryBlockText
} from '../../../src/shared/mercury-profiles'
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
const knownSlotBlock = z.enum([...MERCURY_PROFILE_BLOCK_VALUES, ...MERCURY_TRIGGER_BLOCK_VALUES])

type Slot = Status['slots'][number]
type Run = NonNullable<Status['lastRun']>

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

function previewText(status: Status): string | null {
  if (status.stage !== 'preview') {
    return null
  }
  return status.previewEnrolled
    ? 'Mercury preview: joined on this host.'
    : 'Mercury preview: not joined. Join it from Quirky on your computer.'
}

function blockText(reason: string): string {
  const known = knownSlotBlock.safeParse(reason)
  return known.success ? mercuryBlockText(known.data) : 'Not ready for Mercury.'
}

function slotText(slot: Slot): string {
  if (slot.engine === 'mercury') {
    return 'On Mercury'
  }
  if (slot.block !== null) {
    return blockText(slot.block)
  }
  return slot.spendBlock ? blockText(slot.spendBlock.reason) : 'Ready to move'
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function dollars(micros: number): string {
  return '$' + (micros / 1_000_000).toFixed(2)
}

/** What the last run moved, and the spend still held by the profiles that left Mercury. */
function runLines(run: Run): string[] {
  const moved = run.slots.filter((slot) => slot.result === 'moved').length
  const busy = run.slots.filter((slot) => slot.result === 'busy').length
  const lines = [`Last run ${run.correlationId.slice(0, 8)}: ${moved} moved, ${busy} busy.`]
  const left = run.slots.filter((slot) => slot.from === 'mercury' && slot.result === 'moved')
  const known = left.flatMap((slot) => (slot.unresolved ? [slot.unresolved] : []))
  const calls = known.reduce((sum, held) => sum + held.inFlightCalls + held.uncertainCalls, 0)
  if (calls > 0) {
    const micros = known.reduce((sum, held) => sum + held.heldMicros, 0)
    const unknownCost = known.some((held) => held.unknownCost)
    lines.push(
      unknownCost && micros === 0
        ? `${count(calls, 'unsettled Mercury call', 'unsettled Mercury calls')}. Cost unknown.`
        : `${count(calls, 'unsettled Mercury call still holds', 'unsettled Mercury calls still hold')} ${dollars(micros)} against your limits.${unknownCost ? ' Some have an unknown cost.' : ''}`
    )
  }
  const unstopped = left.filter((slot) => slot.stopConfirmed === false).length
  if (unstopped > 0) {
    lines.push(
      `Mercury may still be running for ${count(unstopped, 'profile', 'profiles')}. Quit and reopen Quirky on your computer to stop it.`
    )
  }
  const unknown = left.length - known.length
  if (unknown > 0) {
    lines.push(`Held spend unknown for ${count(unknown, 'profile', 'profiles')} that left Mercury.`)
  }
  return lines
}

/**
 * Where this host's move to Mercury stands, read from the phone: the preview, each profile in the
 * plan and the last run. The phone may keep Claude or move everything back after confirming;
 * joining the preview, moving to Mercury, keys and consent stay on the computer.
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
  const [confirming, setConfirming] = useState(false)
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
  const onMercury = status.slots.filter((slot) => slot.engine === 'mercury').length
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
      setConfirming(false)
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
  const sentOnly = status.slots.some(
    (slot) => slot.engine === 'claude' && slot.unattendedReady === false
  )
  const preview = previewText(status)
  return (
    <View style={styles.row} testID="mobile-mercury-migration">
      <Text style={styles.title}>Move to Mercury</Text>
      <Text style={styles.text}>{stateText(status)}</Text>
      {preview ? <Text style={styles.meta}>{preview}</Text> : null}
      {blockers.map((block) => (
        <Text key={block} style={styles.meta}>
          {mercuryMigrationBlockText(block)}
        </Text>
      ))}
      {status.slots.map((slot) => (
        <View key={slot.profileKey} style={styles.slot}>
          <Text style={styles.text}>{slot.label}</Text>
          <Text style={styles.meta}>{slotText(slot)}</Text>
        </View>
      ))}
      {sentOnly ? (
        <Text style={styles.meta}>{mercuryBlockText('unattended-unmetered')}</Text>
      ) : null}
      {interrupted ? (
        <Text style={styles.meta}>Continue it from Quirky on your computer, or move back.</Text>
      ) : null}
      {status.lastRun
        ? runLines(status.lastRun).map((line) => (
            <Text key={line} style={styles.meta}>
              {line}
            </Text>
          ))
        : null}
      {status.offer ? (
        <NeedsYouButton
          label="Keep Claude"
          disabled={!connected || busy}
          onPress={() => void act('decline')}
        />
      ) : null}
      {(onMercury > 0 || interrupted) && !confirming ? (
        <NeedsYouButton
          label="Move back to Claude"
          disabled={!connected || busy}
          onPress={() => setConfirming(true)}
        />
      ) : null}
      {confirming ? (
        <View style={styles.confirm}>
          <Text style={styles.text}>
            {`${count(onMercury, 'profile leaves', 'profiles leave')} Mercury. Claude picks up with its own history. Mercury stores and any unsettled turn stay on the Mac.`}
          </Text>
          <NeedsYouButton
            label="Confirm move back"
            tone="destructive"
            disabled={!connected || busy}
            onPress={() => void act('rollback')}
          />
          <NeedsYouButton label="Cancel" disabled={busy} onPress={() => setConfirming(false)} />
        </View>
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
  title: { fontSize: typography.bodySize, fontWeight: '600', color: colors.textPrimary },
  slot: { gap: 2 },
  confirm: { gap: spacing.sm },
  text: { fontSize: typography.bodySize, color: colors.textPrimary },
  meta: { fontSize: typography.metaSize, color: colors.textSecondary },
  error: { fontSize: typography.metaSize, color: colors.statusRed }
}))
