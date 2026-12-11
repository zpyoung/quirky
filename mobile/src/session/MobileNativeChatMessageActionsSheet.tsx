import { useRef, useState } from 'react'
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Copy, GitFork, Reply, TextSelect, Undo2, X } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { ActionSheetContent } from '../components/ActionSheetModal'
import { BottomDrawer } from '../components/BottomDrawer'
import { useClipboardWriter } from '../platform/clipboard'
import { useWindowSafeAreaInsets } from '../layout/side-safe-area'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { nativeChatMessagePlainText } from './mobile-native-chat-message-plain-text'
import type { MobileNativeChatMessageDetails } from './mobile-native-chat-row-overlays'
import type { MobileChatFork } from './use-mobile-chat-fork'
import type { MobileChatRewind } from './use-mobile-chat-rewind'
import { useMobileTranslation } from '../i18n/use-mobile-translation'

type Props = {
  /** The long-pressed message. The owner mounts this only while the sheet is open. */
  message: NativeChatMessage
  /** What the row says about itself above the actions, such as a peer card's exact provenance. */
  details?: MobileNativeChatMessageDetails
  fork?: MobileChatFork
  rewind?: MobileChatRewind
  onClose: () => void
  onReply?: () => void
}

export function MobileNativeChatMessageActionsSheet({
  message,
  details,
  fork,
  rewind,
  onClose,
  onReply
}: Props): React.JSX.Element {
  useMobileColorScheme()
  const clipboard = useClipboardWriter()
  const t = useMobileTranslation()
  const [sheetVisible, setSheetVisible] = useState(true)
  const [selecting, setSelecting] = useState(false)
  const [confirmRewind, setConfirmRewind] = useState<(() => void) | null>(null)
  // Wait for the drawer to unmount before presenting another native modal.
  const selectRequested = useRef(false)
  // Streaming updates must not reset an active native text selection.
  const [text] = useState(() => details?.copyText ?? nativeChatMessagePlainText(message))
  const closeSheet = () => setSheetVisible(false)

  return (
    <>
      <BottomDrawer
        visible={sheetVisible}
        onClose={closeSheet}
        onAfterClose={() => (selectRequested.current ? setSelecting(true) : onClose())}
        dragContentToDismiss
      >
        <ActionSheetContent
          {...(confirmRewind
            ? {
                title: t('session.chat.rewind.confirmTitle', 'Rewind this chat?'),
                message: t(
                  'session.chat.rewind.confirmDetail',
                  'This removes this message and later turns from the chat, and adds the message to your draft. Your queued drafts and workspace files stay as they are. If Undo is available, it expires when the chat changes again.'
                )
              }
            : details
              ? { title: details.title, message: details.message }
              : {})}
          onClose={closeSheet}
          actions={
            confirmRewind
              ? [
                  {
                    label: t('session.chat.rewind.confirm', 'Rewind and edit'),
                    icon: Undo2,
                    destructive: true,
                    onPress: confirmRewind
                  }
                ]
              : [
                  ...(onReply
                    ? [{ label: 'Reply to message', icon: Reply, onPress: onReply }]
                    : []),
                  ...(rewind
                    ? [
                        {
                          label: t('session.chat.rewind.edit', 'Edit and resend'),
                          icon: Undo2,
                          disabled: rewind.unavailable !== null,
                          hint: rewind.unavailable ?? undefined,
                          skipAutoClose: true,
                          onPress: () => setConfirmRewind(() => () => void rewind.run(message.id))
                        }
                      ]
                    : []),
                  {
                    label: 'Copy message',
                    icon: Copy,
                    disabled: text.length === 0,
                    onPress: () => {
                      void clipboard.writeText(text).catch((error: unknown) => {
                        Alert.alert(
                          'Copy failed',
                          error instanceof Error
                            ? error.message
                            : 'The clipboard rejected the text.'
                        )
                      })
                    }
                  },
                  {
                    label: 'Select text',
                    icon: TextSelect,
                    disabled: text.length === 0,
                    onPress: () => {
                      selectRequested.current = true
                    }
                  },
                  ...(fork
                    ? [
                        {
                          label: t('session.chat.fork.fromResponse', 'Fork from this response'),
                          icon: GitFork,
                          disabled: fork.pending || fork.unavailable !== null,
                          onPress: () => {
                            closeSheet()
                            void fork.run({ throughItemId: message.id })
                          }
                        }
                      ]
                    : [])
                ]
          }
        />
      </BottomDrawer>
      {selecting ? <SelectTextScreen text={text} onClose={onClose} /> : null}
    </>
  )
}

function SelectTextScreen({
  text,
  onClose
}: {
  text: string
  onClose: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  const insets = useWindowSafeAreaInsets()
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View
        style={[
          styles.screen,
          {
            paddingTop: insets.top,
            paddingRight: insets.right,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left
          }
        ]}
      >
        <View style={styles.header}>
          <Text style={styles.title}>Select text</Text>
          <Pressable
            onPress={onClose}
            hitSlop={12}
            accessibilityLabel="Close"
            accessibilityRole="button"
            style={styles.close}
          >
            <X size={20} color={colors.textSecondary} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          <Text selectable style={styles.text}>
            {text}
          </Text>
        </ScrollView>
      </View>
    </Modal>
  )
}

const styles = themedStyleSheet(() => ({
  screen: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  title: { color: colors.textPrimary, fontSize: typography.titleSize, fontWeight: '600' },
  close: { padding: spacing.xs },
  body: { padding: spacing.lg },
  text: { color: colors.textPrimary, fontSize: typography.bodySize, lineHeight: 22 }
}))
