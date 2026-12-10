import type { LocalGeneratedChatAttachment } from '../../../../../shared/native-chat-file-attachments'
import {
  prepareNativeChatSessionAttachmentUpload,
  type NativeChatAttachmentOwner
} from '../../native-chat/native-chat-attachment-upload'

export async function saveGeneratedChatAttachment(
  owner: NativeChatAttachmentOwner,
  payload: Exclude<LocalGeneratedChatAttachment, { kind: 'file' }>,
  current: () => boolean
): Promise<string> {
  if (!current()) {
    throw new Error('The attachment no longer belongs to this draft.')
  }
  if (owner.kind === 'local') {
    return window.api.ui.saveChatAttachment(payload)
  }
  if (owner.kind !== 'runtime-session') {
    throw new Error('This chat cannot store attachments.')
  }
  const prepared = await prepareNativeChatSessionAttachmentUpload(owner)
  if (!prepared.ok) {
    throw new Error(prepared.notice)
  }
  if (!current()) {
    throw new Error('The attachment no longer belongs to this draft.')
  }
  return window.api.ui.saveChatAttachment(payload, prepared.target)
}
