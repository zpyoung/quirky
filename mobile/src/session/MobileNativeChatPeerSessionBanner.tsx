import { useContext } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileNativeChatConsultContext } from './mobile-native-chat-consult-context'
import type { MobilePeerSession } from './mobile-native-chat-peer-session'
import { ConsultRowButton, useConsultCall } from './MobileNativeChatConsultRowButton'

/**
 * What a peer session's tab shows where the composer goes: it is a read-only peer, reached through
 * `@@<name>` in the chat it serves, with Start fresh where the host names the peer; or, once the
 * session ended, that its next consult starts a new one.
 */
export function MobileNativeChatPeerSessionBanner({
  peer
}: {
  peer: MobilePeerSession
}): React.JSX.Element {
  useMobileColorScheme()
  const consult = useContext(MobileNativeChatConsultContext)
  const { busy, run } = useConsultCall()
  const { peerKey } = peer
  return (
    <View testID="native-chat-peer-session-banner" style={styles.banner} accessibilityRole="text">
      <Text style={styles.text}>
        {peer.retired
          ? `This ${peer.name} session ended. Its next consult starts a new one.`
          : `Read-only peer session. To ask ${peer.name} something, use @@${peer.name} in the main chat.`}
      </Text>
      {consult && peerKey !== null && !peer.retired ? (
        <ConsultRowButton
          label="Start fresh"
          disabled={busy}
          onPress={() => run(() => consult.actions.startFresh(peerKey))}
        />
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: 10,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder,
    backgroundColor: colors.bgPanel
  },
  text: { flex: 1, color: colors.textSecondary, fontSize: typography.metaSize + 1, lineHeight: 18 }
}))
