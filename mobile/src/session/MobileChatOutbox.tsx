import { Pressable, Text, View } from 'react-native'
import { colors } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { MobileChatOutboxControls } from './use-mobile-chat-outbox'

export function MobileChatOutbox({ outbox }: { outbox: MobileChatOutboxControls }) {
  useMobileColorScheme()
  return outbox.offline || outbox.cards.length > 0 ? (
    <View style={styles.container}>
      {outbox.offline ? (
        <Text style={styles.offline}>Offline · Messages will wait for your desktop</Text>
      ) : null}
      {outbox.cards.map((entry) => (
        <View key={entry.id} style={styles.row}>
          <Text numberOfLines={2} style={styles.message}>
            {entry.state === 'uncertain'
              ? 'Delivery unconfirmed'
              : entry.state === 'paused'
                ? 'Queued, paused'
                : 'Queued'}
            {' · '}
            {entry.text.trim() || 'Attachment'}
          </Text>
          {entry.state === 'paused' &&
          (entry.sessionId === null || entry.sessionId === outbox.sessionId) ? (
            <Pressable accessibilityRole="button" onPress={() => outbox.resume(entry.id)}>
              <Text style={styles.action}>Resume</Text>
            </Pressable>
          ) : null}
          {entry.text.trim() && !entry.attachments?.length ? (
            <Pressable accessibilityRole="button" onPress={() => outbox.edit(entry)}>
              <Text style={styles.action}>Edit</Text>
            </Pressable>
          ) : null}
          <Pressable accessibilityRole="button" onPress={() => outbox.discard(entry.id)}>
            <Text style={styles.action}>Dismiss</Text>
          </Pressable>
        </View>
      ))}
    </View>
  ) : null
}

const styles = themedStyleSheet(() => ({
  container: { paddingHorizontal: 12, borderTopWidth: 1, borderColor: colors.borderSubtle },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 36 },
  message: { flex: 1, color: colors.textMuted, fontSize: 12 },
  offline: { color: colors.textMuted, fontSize: 12, paddingVertical: 8 },
  action: { color: colors.textPrimary, fontSize: 12, paddingVertical: 8 }
}))
