import { useEffect, useState } from 'react'
import { Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { nativeChatRewindReasonCopy } from '@/components/native-chat/native-chat-rewind-copy'
import { AGENT_SESSION_REWIND_UNDO_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import type { AgentSessionRewindUndoResult } from '../../../../../shared/agent-session-rewind'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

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
    sessionId: string
    epoch: string
  } | null>(null)
  const [undoing, setUndoing] = useState(false)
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
  if (
    !supported ||
    busy ||
    !availability ||
    availability.sessionId !== sessionId ||
    availability.epoch !== epoch
  ) {
    return null
  }
  const undo = async () => {
    setUndoing(true)
    try {
      const result = await callRuntimeRpc<AgentSessionRewindUndoResult>(
        target,
        'agentSession.undoRewind',
        {
          sessionId,
          action: 'restore',
          operationId: availability.operationId
        }
      )
      if (result.ok) {
        setAvailability(null)
      } else {
        toast.error(nativeChatRewindReasonCopy(result.reason))
      }
    } catch {
      toast.error(
        translate('components.chat.header.undoRewindFailed', 'Could not undo the chat rewind.')
      )
    } finally {
      setUndoing(false)
    }
  }
  return (
    <Button variant="ghost" size="xs" disabled={undoing} onClick={() => void undo()}>
      <Undo2 aria-hidden="true" />
      {translate('components.chat.header.undoRewind', 'Undo chat rewind')}
    </Button>
  )
}
