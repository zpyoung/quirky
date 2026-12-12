import { useState } from 'react'
import { Text, View } from 'react-native'
import { NeedsYouButton } from '../needs-you/NeedsYouButton'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc-client'
import { mobileBotReopen } from './mobile-bot-operations'

export function MobileBotReopen({
  client,
  connected,
  itemId,
  answer
}: {
  client: RpcClient | null
  connected: boolean
  itemId: string
  answer: string
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'reopened'>('idle')
  const [error, setError] = useState<string | null>(null)
  const reopen = async () => {
    if (client === null || !connected || state !== 'idle') {
      return
    }
    setState('busy')
    setError(null)
    try {
      mobileBotReopen.interpret(await mobileBotReopen.request(client, { itemId }))
      setState('reopened')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not reopen this item.')
      setState('idle')
    }
  }
  return (
    <View style={styles.row}>
      <Text style={styles.text}>Settled by the bot: {answer}</Text>
      {state === 'reopened' ? (
        <Text style={styles.text}>Reopened</Text>
      ) : (
        <NeedsYouButton
          label="Reopen"
          disabled={!connected || state === 'busy'}
          onPress={() => void reopen()}
        />
      )}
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
