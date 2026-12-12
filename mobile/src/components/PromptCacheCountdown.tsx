import { Text, type StyleProp, type TextStyle } from 'react-native'
import { useSharedNow } from '../hooks/use-now'

/** The owning host's Claude cache deadline as a one-second countdown; nothing once it has passed. */
export function PromptCacheCountdown({
  expiresAt,
  style
}: {
  expiresAt: number
  style: StyleProp<TextStyle>
}) {
  const now = useSharedNow(1_000)
  const seconds = Math.ceil((expiresAt - now) / 1_000)
  if (seconds <= 0) {
    return null
  }
  const countdown = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return (
    <Text style={style} accessibilityLabel={`Prompt cache expires in ${seconds} seconds`}>
      Cache {countdown}
    </Text>
  )
}
