import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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
  AgentSessionRewindUndoResultSchema,
  type AgentSessionRewindFileScope,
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
import { reviewHeaderRewindFiles, rewindFileScopeUnverified } from './header-rewind-file-review'

export function ChatUndoRewindAction({
  target,
  sessionId,
  epoch,
  busy
}: {
  target: RuntimeClientTarget
  sessionId: string
  epoch: string | null
  busy: boolean
}): React.JSX.Element | null {
  const supported =
    useStructuredAgentSessionHostCapabilityState(
      target,
      AGENT_SESSION_REWIND_UNDO_RUNTIME_CAPABILITY
    ) === 'supported'
  const [availability, setAvailability] = useState<{
    operationId: string
    scope: string
    epoch: string
    fileRestore: AgentSessionRewindFileScope | null | undefined
  } | null>(null)
  const [undoing, setUndoing] = useState(false)
  const confirm = useConfirmationDialog()
  const scope = `${structuredAgentSessionHostKey(target)}:${sessionId}`
  const [redoOffer, setRedoOffer] = useState<{
    scope: string
    offer: AgentSessionRewindRedoOffer
    fileRestore: AgentSessionRewindFileScope | null | undefined
  } | null>(null)
  const currentRedo =
    redoOffer?.scope === scope && redoOffer.offer.expectedEpoch === epoch ? redoOffer : null
  const redo = currentRedo?.offer
  useEffect(() => {
    if (!supported || !epoch || busy) {
      return
    }
    const read = new AbortController()
    void callRuntimeRpc<unknown>(
      target,
      'agentSession.undoRewind',
      { sessionId, action: 'status' },
      { signal: read.signal }
    )
      .then((response) => {
        if (!read.signal.aborted) {
          const { data: result } = AgentSessionRewindUndoResultSchema.safeParse(response)
          setAvailability(
            result?.ok
              ? { operationId: result.operationId, scope, epoch, fileRestore: result.fileRestore }
              : null
          )
        }
      })
      .catch(() => {
        if (!read.signal.aborted) {
          setAvailability(null)
        }
      })
    return () => read.abort()
  }, [busy, epoch, scope, sessionId, supported, target])
  const undoOffer =
    availability?.scope === scope && availability.epoch === epoch ? availability : null
  const offer = redo ?? undoOffer
  const actionable = supported && !busy ? offer : null
  const currentAction = useRef<typeof actionable>(null)
  useLayoutEffect(() => {
    currentAction.current = actionable
    return () => {
      currentAction.current = null
    }
  }, [actionable])
  if (!supported || busy || (!undoOffer && !redo)) {
    return null
  }
  const act = async () => {
    setUndoing(true)
    try {
      const fileRestore = currentRedo
        ? redo?.restoreFiles
          ? currentRedo.fileRestore
          : null
        : undoOffer?.fileRestore
      if (
        fileRestore === undefined ||
        (redo?.restoreFiles && redo.redoOf.fileRestoreDirectory !== fileRestore?.directory)
      ) {
        toast.error(rewindFileScopeUnverified())
        return
      }
      if (fileRestore) {
        const review = reviewHeaderRewindFiles(target, fileRestore)
        if (!review.ok) {
          toast.error(review.reason)
          return
        }
        try {
          const confirmed = await confirm({
            title: redo
              ? translate('components.chat.header.redoRewind', 'Redo chat rewind')
              : translate('components.chat.header.undoRewind', 'Undo chat rewind'),
            description: redo
              ? translate(
                  'components.chat.header.redoRewindFilesNote',
                  'This rewinds the workspace files to the same checkpoint again, including any saved edits made since Undo.'
                )
              : translate(
                  'components.chat.header.undoRewindFilesNote',
                  'This restores the chat and the files saved immediately before the rewind, replacing later file changes in this workspace.'
                ),
            confirmLabel: redo
              ? translate('components.chat.header.redoRewindAndFiles', 'Redo chat and file rewind')
              : translate('components.chat.header.undoRewindAndFiles', 'Undo chat and file rewind'),
            cancelLabel: translate('components.native-chat.rewind.cancel', 'Cancel'),
            confirmVariant: 'destructive',
            cancelVariant: 'ghost'
          })
          if (!confirmed || currentAction.current !== offer) {
            return
          }
          const blocked = review.blockedReason()
          if (blocked) {
            toast.error(blocked)
            return
          }
        } finally {
          review.stop()
        }
      }
      if (redo) {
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
          operationId: undoOffer.operationId,
          ...(fileRestore ? { fileRestoreDirectory: fileRestore.directory } : {})
        }
      )
      if (result.ok) {
        setAvailability(null)
        setRedoOffer(
          result.redo ? { scope, offer: result.redo, fileRestore: result.fileRestore } : null
        )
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
