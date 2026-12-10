import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { triggerError, triggerSelection } from '../platform/haptics'
import type { RpcClient } from '../transport/rpc-client'
import { answerFloorHold, withoutOldClientLine, type AvatarFloorHold } from './avatar-floor-holds'
import { needsYouCardStyles as styles } from './avatar-needs-you-card-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

const ANSWERS = [
  { approve: true, label: 'Approve' },
  { approve: false, label: 'Decline' }
] as const

/** One floor hold's card; keyed by ask id so busy and error state never cross holds. */
export function AvatarFloorHoldCard({
  client,
  hold,
  kicker,
  hasNext,
  onAnswered,
  onNext
}: {
  client: RpcClient | null
  hold: AvatarFloorHold
  kicker: string
  hasNext: boolean
  onAnswered: () => void
  onNext: () => void
}) {
  useMobileColorScheme()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const answer = async (approve: boolean): Promise<void> => {
    if (client === null || busy) {
      return
    }
    setBusy(true)
    setError(null)
    const outcome = await answerFloorHold(client, hold, approve)
    setBusy(false)
    if (outcome.kind === 'failed') {
      triggerError()
      setError(outcome.message)
      return
    }
    // a hold already settled elsewhere leaves the queue just like one answered here
    if (outcome.kind === 'answered') {
      triggerSelection()
    }
    onAnswered()
  }

  return (
    <View style={styles.card} testID="avatar-floor-hold-card">
      <Text style={styles.cardKicker}>{kicker}</Text>
      {hold.header !== null ? <Text style={styles.question}>{hold.header}</Text> : null}
      <Text style={styles.holdText} selectable>
        {hold.verified ? withoutOldClientLine(hold.question) : hold.question}
      </Text>
      <View style={styles.options}>
        {ANSWERS.map(({ approve, label }) => (
          <Pressable
            key={label}
            accessibilityRole="button"
            accessibilityLabel={label}
            disabled={busy || client === null}
            style={({ pressed }) => [
              styles.option,
              pressed && styles.optionPressed,
              busy && styles.optionDisabled
            ]}
            onPress={() => void answer(approve)}
          >
            <Text style={styles.optionLabel}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {error !== null ? <Text style={styles.error}>{error}</Text> : null}
      {hasNext ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Next item"
          style={styles.next}
          onPress={onNext}
        >
          <Text style={styles.nextLabel}>Next →</Text>
        </Pressable>
      ) : null}
    </View>
  )
}
