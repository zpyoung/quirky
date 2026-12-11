import { useMemo } from 'react'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session-journal-types'
import { chatFileReferences } from '../../../../../shared/native-chat-file-attachments'
import { ChatMediaButton } from '../ChatMediaGallery'
import { attachmentPairingRevision } from '../chat-attachment-reader'
import type { ChatMediaEntry } from '../chat-media-gallery-context'
import { useChatTurnEnv } from './chat-turn-env'
import { translate } from '@/i18n/i18n'

export function ChatUserAttachments({
  text,
  blocks
}: {
  text: string
  blocks: AgentJournalMessageItem['blocks']
}): React.JSX.Element {
  const { target, sessionId, worktreeId, workspaceRoot } = useChatTurnEnv()
  const pairingRevision = attachmentPairingRevision(target)
  const { prose, entries } = useMemo(() => {
    const files = chatFileReferences(text)
    const entries: ChatMediaEntry[] = []
    let prose = ''
    let offset = 0
    for (const file of files) {
      prose += text.slice(offset, file.from)
      offset = file.to
      const image = /\.(?:png|jpe?g|gif|webp|bmp|ico|svg)$/i.test(file.name)
      entries.push({
        name: file.name,
        image,
        file: { ...file, image, target, sessionId, worktreeId, workspaceRoot, pairingRevision }
      })
    }
    prose += text.slice(offset)
    for (const block of blocks) {
      if (block.type !== 'image-ref') {
        continue
      }
      if (block.path) {
        const name = block.alt || block.path.slice(block.path.lastIndexOf('/') + 1) || 'Image'
        entries.push({
          name,
          image: true,
          file: {
            path: block.path,
            name,
            image: true,
            target,
            sessionId,
            worktreeId,
            workspaceRoot,
            pairingRevision
          }
        })
      } else {
        // A transcript URL isn't permission to fetch from an external site.
        entries.push({ name: block.alt || block.url || 'Image', image: true })
      }
    }
    return { prose, entries }
  }, [text, blocks, target, sessionId, worktreeId, workspaceRoot, pairingRevision])
  return (
    <>
      {prose.trim() ? <p className="whitespace-pre-wrap">{prose}</p> : null}
      {entries.length ? (
        <div
          className="mt-1 flex flex-wrap gap-1 text-xs text-muted-foreground"
          aria-label={translate(
            'auto.components.chat.turn.ChatUserAttachments.6718eb498e',
            'Attachments'
          )}
        >
          {entries.map((entry, index) =>
            entry.file ? (
              <ChatMediaButton key={`${entry.file.path}:${index}`} entry={entry} />
            ) : (
              <span key={index}>{entry.name}</span>
            )
          )}
        </div>
      ) : null}
    </>
  )
}
