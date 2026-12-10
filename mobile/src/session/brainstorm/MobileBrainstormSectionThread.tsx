import { useState } from 'react'
import { Text, View } from 'react-native'
import type { Thread } from '../../../../src/shared/agent-session-brainstorm/brainstorm-journal-items'
import { colors, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import {
  BrainstormActionRow,
  BrainstormButton,
  BrainstormTextField,
  brainstormStyles
} from './MobileBrainstormControls'
import type { MobileBrainstormActions } from './mobile-brainstorm-operations'
import { useMobileBrainstormSubmission } from './use-mobile-brainstorm-submission'

type Props = {
  blockId: string
  /** The threads already pinned to this section. */
  threads: readonly Thread[]
  actions: MobileBrainstormActions | null
}

/** One section's comment threads with their addressed state, and a Comment action that pins a new
 *  comment to the section or replies in its latest thread. */
export function MobileBrainstormSectionThread({
  blockId,
  threads,
  actions
}: Props): React.JSX.Element {
  useMobileColorScheme()
  const [composing, setComposing] = useState(false)
  const [text, setText] = useState('')
  const { busy, error, run } = useMobileBrainstormSubmission()
  const disabled = busy || actions === null
  const replyTo = threads[threads.length - 1]?.id

  const send = () => {
    const body = text.trim()
    if (!actions || body === '') {
      return
    }
    void run(async () => {
      const result = await actions.comment(blockId, body, replyTo)
      if (result.ok) {
        setText('')
        setComposing(false)
      }
      return result
    })
  }

  return (
    <View style={styles.threads}>
      {threads.map((thread) => (
        <View key={thread.id} style={styles.thread}>
          {thread.messages.map((message) => (
            <View key={`${message.at}:${message.from}:${message.text}`}>
              <Text style={brainstormStyles.eyebrow}>
                {message.from === 'owner' ? 'You' : 'Agent'}
              </Text>
              <Text style={styles.message}>{message.text}</Text>
            </View>
          ))}
          {thread.resolution ? (
            <Text style={brainstormStyles.muted}>
              {thread.resolution === 'addressed' ? 'Addressed' : 'Not addressed'}
            </Text>
          ) : null}
        </View>
      ))}
      {composing ? (
        <View>
          <BrainstormTextField
            value={text}
            onChangeText={setText}
            placeholder="Comment on this section"
            disabled={disabled}
          />
          <BrainstormActionRow error={error}>
            <BrainstormButton
              label="Cancel comment"
              disabled={busy}
              onPress={() => {
                setComposing(false)
                setText('')
              }}
            />
            <BrainstormButton
              label="Send comment"
              primary
              disabled={disabled || text.trim() === ''}
              onPress={send}
            />
          </BrainstormActionRow>
        </View>
      ) : (
        <View style={styles.compose}>
          <BrainstormButton
            label="Comment"
            disabled={disabled}
            onPress={() => setComposing(true)}
          />
        </View>
      )}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  threads: { gap: spacing.xs },
  thread: {
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.card,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  message: { color: colors.textPrimary, fontSize: typography.bodySize },
  compose: { alignItems: 'flex-start' }
}))
