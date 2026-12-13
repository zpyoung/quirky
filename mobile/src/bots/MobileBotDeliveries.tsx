import { useState } from 'react'
import { Text, View } from 'react-native'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import { mobileBotDelivery, type MobileBotDelivery } from './mobile-bot-operations'

type Action = 'retry' | 'discard' | 'confirm'

function stateText(delivery: MobileBotDelivery): string {
  switch (delivery.state) {
    case 'unknown':
      return 'Might have run; it won’t be sent again on its own'
    case 'dead':
      return `Stopped after ${delivery.attempts} tries${delivery.reason ? `: ${delivery.reason}` : ''}`
    case 'leased':
    case 'dispatching':
      return 'Sending'
    default:
      return delivery.reason?.startsWith('refused:') ? 'Held until Mercury may run it' : 'Waiting'
  }
}

function actions(delivery: MobileBotDelivery): { action: Action; label: string }[] {
  if (delivery.state === 'dead') {
    return [
      { action: 'retry', label: 'Retry' },
      { action: 'discard', label: 'Discard' }
    ]
  }
  if (delivery.state === 'unknown') {
    return [
      { action: 'confirm', label: 'It ran' },
      { action: 'retry', label: 'Send again' },
      { action: 'discard', label: 'Discard' }
    ]
  }
  return []
}

/**
 * A bot's next wake and the deliveries waiting for it, with your decision on any that stopped, as
 * the computer's settings show them. Hidden on hosts too old to report deliveries.
 */
export function MobileBotDeliveries({
  client,
  connected,
  botId,
  paused,
  deliveries,
  nextWakeAt
}: {
  client: RpcClient | null
  connected: boolean
  botId: string
  paused: boolean
  deliveries: MobileBotDelivery[] | undefined
  nextWakeAt: number | null | undefined
}) {
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (deliveries === undefined) {
    return null
  }
  const decide = async (delivery: MobileBotDelivery, action: Action) => {
    if (client === null || busy) {
      return
    }
    setBusy(delivery.id)
    setError(null)
    try {
      mobileBotDelivery.interpret(
        await mobileBotDelivery.request(client, { botId, deliveryId: delivery.id, action })
      )
      setDecided((current) => new Set([...current, delivery.id]))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not change this delivery.')
    } finally {
      setBusy(null)
    }
  }
  const shown = deliveries.filter((delivery) => !decided.has(delivery.id))
  return (
    <View style={styles.panel} testID="mobile-bot-deliveries">
      <Text style={styles.secondary}>
        {paused
          ? 'Paused. Due wakes wait and nothing new is sent.'
          : nextWakeAt == null
            ? 'Nothing is set to wake it.'
            : `Next wake ${new Date(nextWakeAt).toLocaleString()}`}
      </Text>
      {shown.map((delivery) => (
        <View key={delivery.id} style={styles.row} testID="mobile-bot-delivery">
          <Text style={styles.text}>{delivery.title}</Text>
          <Text style={styles.secondary}>{stateText(delivery)}</Text>
          <View style={styles.actions}>
            {actions(delivery).map(({ action, label }) => (
              <NeedsYouButton
                key={action}
                label={label}
                disabled={!connected || busy !== null}
                onPress={() => void decide(delivery, action)}
              />
            ))}
          </View>
        </View>
      ))}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  panel: { gap: spacing.sm, padding: spacing.md, backgroundColor: colors.bgPanel },
  row: { gap: spacing.xs },
  actions: { flexDirection: 'row', gap: spacing.sm },
  text: { fontSize: typography.bodySize, color: colors.textPrimary },
  secondary: { fontSize: typography.metaSize, color: colors.textSecondary },
  error: { fontSize: typography.metaSize, color: colors.statusRed }
}))
