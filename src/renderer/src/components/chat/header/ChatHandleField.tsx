import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Input } from '@/components/ui/input'
import { translate } from '@/i18n/i18n'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { renameAgentMention } from '@/runtime/agent-mention-client'
import {
  AGENT_MENTION_HANDLE_MAX_LENGTH,
  normalizeAgentMentionHandle
} from '../../../../../shared/agent-mention-handle'
import { AGENT_MENTION_ERROR_CODES } from '../../../../../shared/agent-mention-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { useAgentMentionDirectory } from '../session/use-agent-mention-directory'

function renameFailureText(error: unknown, handle: string): string {
  const code = error instanceof RuntimeRpcCallError ? error.code : ''
  switch (code) {
    case AGENT_MENTION_ERROR_CODES.handleInvalid:
      return translate(
        'components.chat.header.handleInvalid',
        'A handle is 2 to 24 lowercase letters, digits or single hyphens, starting with a letter.'
      )
    case AGENT_MENTION_ERROR_CODES.handleReserved:
      return translate(
        'components.chat.header.handleReserved',
        "@@{{handle}} is reserved or a saved peer's name. Pick another handle.",
        { handle }
      )
    case AGENT_MENTION_ERROR_CODES.handleTaken:
      return translate(
        'components.chat.header.handleTaken',
        'Another chat already goes by @@{{handle}}.',
        { handle }
      )
    default:
      return translate(
        'components.chat.header.handleRenameFailed',
        'Could not rename: {{message}}',
        {
          message: error instanceof Error ? error.message : String(error)
        }
      )
  }
}

/**
 * The handle other agents ping this chat by, shown beside its title once the host serves pings.
 * Clicking it renames it in place, the way the title renames.
 */
export function ChatHandleField({
  target,
  sessionId
}: {
  target: RuntimeClientTarget
  sessionId: string
}): React.JSX.Element | null {
  const { own, refresh } = useAgentMentionDirectory(target, sessionId)
  const [editing, setEditing] = useState(false)
  const input = useRef<HTMLInputElement | null>(null)
  const cancelled = useRef(false)
  useEffect(() => {
    if (editing) {
      cancelled.current = false
      input.current?.focus()
      input.current?.select()
    }
  }, [editing])
  if (!own) {
    return null
  }
  const save = (): void => {
    if (cancelled.current) {
      return
    }
    setEditing(false)
    const typed = (input.current?.value ?? '').trim()
    const next = normalizeAgentMentionHandle(typed) ?? typed.replace(/^@@?/, '')
    if (next === '' || next === own.handle) {
      return
    }
    void renameAgentMention(target, own.sessionId ?? sessionId, next)
      .then(() => refresh())
      .catch((error: unknown) => toast.error(renameFailureText(error, next)))
  }
  if (editing) {
    return (
      <Input
        ref={input}
        className="w-36 shrink-0"
        aria-label={translate('components.chat.header.chatHandle', 'Chat handle')}
        defaultValue={own.handle}
        maxLength={AGENT_MENTION_HANDLE_MAX_LENGTH + 2}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            save()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            cancelled.current = true
            setEditing(false)
          }
        }}
      />
    )
  }
  return (
    <button
      type="button"
      data-chat-header-handle=""
      aria-label={translate('components.chat.header.renameHandle', 'Rename handle: @@{{handle}}', {
        handle: own.handle
      })}
      title={translate(
        'components.chat.header.handleTitle',
        'Ping this chat as @@{{handle}}. Click to rename.',
        { handle: own.handle }
      )}
      onClick={() => setEditing(true)}
      className="shrink-0 cursor-text rounded-md font-mono hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      @@{own.handle}
    </button>
  )
}
