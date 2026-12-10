import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { nativeChatReplyFor, type NativeChatReply } from '../../../src/shared/native-chat-reply'
import { nativeChatMessagePlainText } from './mobile-native-chat-message-plain-text'
import { MobileNativeChatImageViewer } from './MobileNativeChatImageViewer'
import { MobileNativeChatMessageActionsSheet } from './MobileNativeChatMessageActionsSheet'
import { MobileChatAttachmentSheet } from './MobileChatAttachmentSheet'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import {
  MobileNativeChatRowOverlaysContext,
  type MobileNativeChatMessageDetails,
  type MobileNativeChatViewedImage,
  type MobileNativeChatViewedAttachment
} from './mobile-native-chat-row-overlays'
import {
  useMobileNativeChatConversationState,
  type MobileNativeChatConversation
} from './use-mobile-native-chat-conversation-state'
import type { MobileChatFork } from './use-mobile-chat-fork'
import type { MobileChatRewind } from './use-mobile-chat-rewind'

/** The chat surface, from which any row can open a picture full size or its actions sheet. */
export function MobileNativeChatRowOverlaysHost({
  conversation,
  fork,
  rewind,
  children,
  onReply,
  replyAgent,
  attachmentSource = null
}: {
  conversation: MobileNativeChatConversation
  fork?: MobileChatFork
  rewind?: MobileChatRewind
  children?: React.ReactNode
  onReply?: (reply: NativeChatReply) => void
  replyAgent?: string
  attachmentSource?: MobileNativeChatVisualSource | null
}): React.JSX.Element {
  // What a row opened belongs to the conversation it was opened in. The message is kept as it was
  // pressed, so the sheet reads its words once.
  const [shown, setShown] = useMobileNativeChatConversationState<{
    image?: MobileNativeChatViewedImage
    attachment?: MobileNativeChatViewedAttachment
    actionsFor?: NativeChatMessage
    details?: MobileNativeChatMessageDetails
  }>(conversation)
  const overlays = useMemo(
    () => ({
      openImage: (image: MobileNativeChatViewedImage) => setShown({ image }),
      openAttachment: (attachment: MobileNativeChatViewedAttachment) => setShown({ attachment }),
      openActions: (actionsFor: NativeChatMessage, details?: MobileNativeChatMessageDetails) =>
        setShown(details ? { actionsFor, details } : { actionsFor })
    }),
    [setShown]
  )
  // Built once per change, so the chat re-rendering on each streamed word leaves it alone.
  const opened = useMemo(() => {
    const close = () => setShown(null)
    const message = shown?.actionsFor
    const reply =
      onReply &&
      message?.journalPosition &&
      !message.unsent &&
      !message.queued &&
      !message.command &&
      !message.from &&
      message.state !== 'running' &&
      (message.role === 'user' || message.role === 'assistant')
        ? nativeChatReplyFor(
            nativeChatMessagePlainText(message),
            message.role === 'user' ? null : (replyAgent ?? null)
          )
        : null
    return shown?.attachment ? (
      <MobileChatAttachmentSheet
        key={shown.attachment.path}
        {...shown.attachment}
        source={attachmentSource}
        onClose={close}
      />
    ) : shown?.image ? (
      <MobileNativeChatImageViewer {...shown.image} onClose={close} />
    ) : shown?.actionsFor ? (
      <MobileNativeChatMessageActionsSheet
        message={shown.actionsFor}
        {...(shown.details ? { details: shown.details } : {})}
        {...(fork?.responses.has(shown.actionsFor.id) ? { fork } : {})}
        {...(rewind?.targets.has(shown.actionsFor.id) ? { rewind } : {})}
        {...(reply && onReply ? { onReply: () => onReply(reply) } : {})}
        onClose={close}
      />
    ) : null
  }, [fork, rewind, shown, setShown, onReply, replyAgent, attachmentSource])
  return (
    <MobileNativeChatRowOverlaysContext.Provider value={overlays}>
      {children}
      {opened}
    </MobileNativeChatRowOverlaysContext.Provider>
  )
}
