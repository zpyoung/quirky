import { useEffect, useState } from 'react'
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { z } from 'zod'
import { AGENT_SESSION_ATTACHMENT_CHUNK_BASE64_CHARS } from '../../../src/shared/agent-session-attachments'
import { isChatAttachmentPlainText } from '../../../src/shared/native-chat-file-attachments'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useWindowSafeAreaInsets } from '../layout/side-safe-area'
import { useClipboardWriter } from '../platform/clipboard'
import { decodeBase64Bytes } from '../transport/base64-byte-codec'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import { MobileImageBase64Accumulator } from './mobile-image-base64-accumulator'
import { MobileNativeChatImageViewer } from './MobileNativeChatImageViewer'

const attachmentChunk = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session-attachment.read-chunk',
    method: 'agentSessionAttachment.read',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'agent-session-attachment-chunk',
      z.object({
        contentBase64: z.string().max(AGENT_SESSION_ATTACHMENT_CHUNK_BASE64_CHARS),
        bytesRead: z.number().int().nonnegative(),
        size: z.number().int().nonnegative(),
        mtimeMs: z.number(),
        ctimeMs: z.number(),
        eof: z.boolean(),
        mimeType: z.string().optional()
      })
    )
  })
)

const PHONE_IMAGE_LIMIT = 4 * 1024 * 1024
const PHONE_TEXT_LIMIT = 128 * 1024

type AttachmentRead = { image: string } | { text: string; truncated: boolean } | { message: string }

async function readAttachment(
  source: MobileNativeChatVisualSource,
  path: string,
  active: () => boolean
): Promise<AttachmentRead> {
  const address = source.scopedAttachmentReads ? { path, sessionId: source.sessionId } : { path }
  const read = async (offset: number) =>
    attachmentChunk.interpret(
      await attachmentChunk.request(
        source.client,
        { ...address, offset },
        { timeoutMs: 15_000, budgetSpansConnect: true }
      )
    )
  const first = await read(0)
  if (first.mimeType?.startsWith('image/') && first.mimeType !== 'image/svg+xml') {
    if (first.size > PHONE_IMAGE_LIMIT) {
      return { message: 'This image is too large to preview on the phone.' }
    }
    const output = new MobileImageBase64Accumulator()
    let offset = 0
    let part = first
    for (;;) {
      const bytes = decodeBase64Bytes(part.contentBase64)
      if (
        bytes.length !== part.bytesRead ||
        part.size !== first.size ||
        part.mtimeMs !== first.mtimeMs ||
        part.ctimeMs !== first.ctimeMs ||
        offset + bytes.length > first.size ||
        (!part.eof && !bytes.length)
      ) {
        throw new Error('The attachment changed.')
      }
      output.append(bytes)
      if (part.eof && offset + bytes.length === first.size) {
        return { image: `data:${first.mimeType};base64,${output.finish()}` }
      }
      if (part.eof || !active()) {
        throw new Error('The attachment is no longer available.')
      }
      offset += bytes.length
      part = await read(offset)
    }
  }
  if (!first.mimeType) {
    const bytes = decodeBase64Bytes(first.contentBase64)
    const truncated = first.size > PHONE_TEXT_LIMIT || !first.eof
    const text = new TextDecoder().decode(bytes).slice(0, PHONE_TEXT_LIMIT)
    if (!text.includes('\ufffd') && isChatAttachmentPlainText(text)) {
      return { text, truncated }
    }
  }
  return { message: 'No inline preview for this file type on the phone.' }
}

export function MobileChatAttachmentSheet({
  path,
  name,
  source,
  onClose
}: {
  path: string
  name: string
  source: MobileNativeChatVisualSource | null
  onClose: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  const clipboard = useClipboardWriter()
  const [result, setResult] = useState<AttachmentRead | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)
  const [copyMessage, setCopyMessage] = useState('')
  const insets = useWindowSafeAreaInsets()
  useEffect(() => {
    if (!source) {
      return
    }
    let active = true
    void readAttachment(source, path, () => active).then(
      (next) => {
        if (active) {
          setResult(next)
        }
      },
      () => {
        if (active) {
          setFailed(true)
        }
      }
    )
    return () => {
      active = false
    }
  }, [source, path, attempt])
  if (source && result && 'image' in result) {
    return <MobileNativeChatImageViewer uri={result.image} label={name} onClose={onClose} />
  }
  return (
    <Modal visible onRequestClose={onClose} animationType="slide">
      <View
        style={[
          styles.screen,
          { paddingTop: insets.top + spacing.md, paddingBottom: insets.bottom + spacing.md }
        ]}
      >
        <View style={styles.actions}>
          <Text style={styles.title} accessibilityRole="header" numberOfLines={1}>
            {name}
          </Text>
          <Pressable onPress={onClose} accessibilityRole="button">
            <Text style={styles.action}>Close</Text>
          </Pressable>
        </View>
        {!source ? (
          <Text style={styles.words}>Update the host to preview this attachment.</Text>
        ) : failed ? (
          <View>
            <Text style={styles.words} accessibilityRole="alert">
              Could not load the attachment.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setFailed(false)
                setAttempt(attempt + 1)
              }}
            >
              <Text style={styles.action}>Retry</Text>
            </Pressable>
          </View>
        ) : result && 'text' in result ? (
          <ScrollView>
            <Text selectable style={styles.words}>
              {result.text || 'Empty file'}
            </Text>
            {result.truncated ? (
              <Text style={styles.words}>Showing the start of this file.</Text>
            ) : null}
          </ScrollView>
        ) : result && 'message' in result ? (
          <Text style={styles.words}>{result.message}</Text>
        ) : (
          <ActivityIndicator accessibilityLabel="Loading attachment" color={colors.textPrimary} />
        )}
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void clipboard.writeText(path).then(
              () => setCopyMessage('Path copied'),
              () => setCopyMessage('Could not copy path')
            )
          }}
        >
          <Text style={styles.action}>Copy host path</Text>
        </Pressable>
        {copyMessage ? (
          <Text accessibilityLiveRegion="polite" style={styles.words}>
            {copyMessage}
          </Text>
        ) : null}
      </View>
    </Modal>
  )
}

const styles = themedStyleSheet(() => ({
  screen: {
    flex: 1,
    backgroundColor: colors.bgBase,
    gap: spacing.md,
    paddingHorizontal: spacing.lg
  },
  actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  title: { color: colors.textPrimary, flex: 1, fontWeight: '600', fontSize: 17 },
  action: { color: colors.textPrimary, paddingVertical: spacing.sm, fontWeight: '600' },
  words: { color: colors.textPrimary }
}))
