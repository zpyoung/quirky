import { useEffect, useRef, useState } from 'react'
import { Redo2, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/confirmation-dialog-context'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapabilityState
} from '@/runtime/structured-agent-session-host-capability'
import { nativeChatRewindReasonCopy } from '@/components/native-chat/native-chat-rewind-copy'
import { AGENT_SESSION_REWIND_UNDO_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import {
  agentSessionRewindFields,
  type AgentSessionRewindResult,
  type AgentSessionRewindUndoResult
} from '../../../../../shared/agent-session-rewind'
import type { AgentSessionRewindRedoOffer } from '../../../../../shared/agent-session-rewind-redo'
import type { AgentSessionMutationResult } from '../../../../../shared/agent-session-wire'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../../shared/structured-agent-session-mutation'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

export function ChatUndoRewindAction({
  target,
  sessionId,
  epoch,
  busy,
  fileRewindBlockedReason
}: {
  target: RuntimeClientTarget
  sessionId: string
  epoch: string | null
  busy: boolean
  fileRewindBlockedReason?: (() => string | undefined) | undefined
}): React.JSX.Element | null {
  const supported =
    useStructuredAgentSessionHostCapabilityState(
      target,
      AGENT_SESSION_REWIND_UNDO_RUNTIME_CAPABILITY
    ) === 'supported'
  const [availability, setAvailability] = useState<{
    operationId: string
    sessionId: string
    epoch: string
  } | null>(null)
  const [undoing, setUndoing] = useState(false)
  const confirm = useConfirmationDialog()
  const scope = `${structuredAgentSessionHostKey(target)}:${sessionId}`
  const openView = useRef<{ scope: string; epoch: string | null } | null>(null)
  useEffect(() => {
    openView.current = { scope, epoch }
    return () => {
      openView.current = null
    }
  }, [scope, epoch])
  const [redoOffer, setRedoOffer] = useState<{
    scope: string
    offer: AgentSessionRewindRedoOffer
  } | null>(null)
  const redo =
    redoOffer?.scope === scope && redoOffer.offer.expectedEpoch === epoch ? redoOffer.offer : null
  useEffect(() => {
    if (!supported || !epoch || busy) {
      return
    }
    const read = new AbortController()
    void callRuntimeRpc<AgentSessionRewindUndoResult>(
      target,
      'agentSession.undoRewind',
      { sessionId, action: 'status' },
      { signal: read.signal }
    )
      .then((result) => {
        if (!read.signal.aborted) {
          setAvailability(result.ok ? { operationId: result.operationId, sessionId, epoch } : null)
        }
      })
      .catch(() => {
        if (!read.signal.aborted) {
          setAvailability(null)
        }
      })
    return () => read.abort()
  }, [busy, epoch, sessionId, supported, target])
  const undoOffer =
    availability?.sessionId === sessionId && availability.epoch === epoch ? availability : null
  if (!supported || busy || (!undoOffer && !redo)) {
    return null
  }
  const act = async () => {
    setUndoing(true)
    try {
      if (redo) {
        if (redo.restoreFiles) {
          const blocked = fileRewindBlockedReason
            ? fileRewindBlockedReason()
            : translate(
                'components.native-chat.rewind.workspaceNotConfirmed',
                "Quirky couldn't confirm which workspace files this chat uses."
              )
          if (blocked) {
            toast.error(blocked)
            return
          }
          const confirmed = await confirm({
            title: translate('components.chat.header.redoRewind', 'Redo chat rewind'),
            description: translate(
              'components.chat.header.redoRewindFilesNote',
              'This rewinds the workspace files to the same checkpoint again, including any saved edits made since Undo.'
            ),
            confirmLabel: translate(
              'components.chat.header.redoRewindAndFiles',
              'Redo chat and file rewind'
            ),
            cancelLabel: translate('components.native-chat.rewind.cancel', 'Cancel'),
            confirmVariant: 'destructive',
            cancelVariant: 'ghost'
          })
          if (!confirmed || openView.current?.scope !== scope || openView.current.epoch !== epoch) {
            return
          }
          const stillBlocked = fileRewindBlockedReason?.()
          if (stillBlocked) {
            toast.error(stillBlocked)
            return
          }
        }
        const fields = agentSessionRewindFields(redo)
        const result = await callRuntimeRpc<AgentSessionMutationResult<AgentSessionRewindResult>>(
          target,
          'agentSession.rewind',
          {
            ...fields,
            envelope: {
              sessionId,
              clientOperationId: createStructuredAgentSessionOperationId(createBrowserUuid),
              expectedRuntimeFence: redo.fence,
              payloadFingerprint: structuredAgentSessionPayloadFingerprint({
                method: 'agentSession.rewind',
                sessionId,
                fields
              })
            }
          }
        )
        if (result.ok) {
          setRedoOffer(null)
        } else {
          const { details } = result.refusal
          const reason = details && 'rewindReason' in details ? details.rewindReason : undefined
          if (reason === 'stale-epoch') {
            setRedoOffer(null)
          }
          toast.error(nativeChatRewindReasonCopy(reason))
        }
        return
      }
      if (!undoOffer) {
        return
      }
      const result = await callRuntimeRpc<AgentSessionRewindUndoResult>(
        target,
        'agentSession.undoRewind',
        {
          sessionId,
          action: 'restore',
          operationId: undoOffer.operationId
        }
      )
      if (result.ok) {
        setAvailability(null)
        setRedoOffer(result.redo ? { scope, offer: result.redo } : null)
      } else {
        toast.error(nativeChatRewindReasonCopy(result.reason))
      }
    } catch {
      toast.error(
        redo
          ? translate('components.chat.header.redoRewindFailed', 'Could not redo the chat rewind.')
          : translate('components.chat.header.undoRewindFailed', 'Could not undo the chat rewind.')
      )
    } finally {
      setUndoing(false)
    }
  }
  const Icon = redo ? Redo2 : Undo2
  return (
    <Button variant="ghost" size="xs" disabled={undoing} onClick={() => void act()}>
      <Icon aria-hidden="true" />
      {redo
        ? translate('components.chat.header.redoRewind', 'Redo chat rewind')
        : translate('components.chat.header.undoRewind', 'Undo chat rewind')}
    </Button>
  )
}
