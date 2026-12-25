import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useStructuredAgentSessionLaunchDraft } from '@/lib/structured-agent-session-launch-registry'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { structuredAgentSessionFreshStartCaller } from '@/runtime/structured-agent-session-v1-chat-client'
import { useHostStructuredAgent } from '@/runtime/use-host-structured-agent'
import { AGENT_SESSION_FRESH_START_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import { FreshStartFlow } from '../../../../../shared/fresh-start-flow'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { FreshStartDialog } from './FreshStartDialog'
import { startFreshWords } from './fresh-start-words'

type OpenChat = (sessionId: string, agent?: string) => void

function FreshStart({
  target,
  sessionId,
  onStarted
}: {
  target: RuntimeClientTarget
  sessionId: string
  onStarted: OpenChat
}): React.JSX.Element {
  const button = useRef<HTMLButtonElement>(null)
  const openChat = useRef(onStarted)
  useLayoutEffect(() => {
    openChat.current = onStarted
  }, [onStarted])
  const flow = useMemo(() => {
    const caller = structuredAgentSessionFreshStartCaller(target, sessionId)
    return new FreshStartFlow(
      () => caller,
      (chat) => openChat.current(chat.sessionId, chat.agent)
    )
  }, [sessionId, target])
  const step = useSyncExternalStore(flow.subscribe, flow.getStep)
  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="ghost"
        size="xs"
        disabled={step.at === 'checking' || step.at === 'starting'}
        aria-busy={step.at === 'checking'}
        title={translate(
          'components.chat.freshStart.hint',
          'Go on with this request in a new chat, without the approach that stalled'
        )}
        onClick={flow.open}
      >
        <RotateCcw aria-hidden="true" />
        <span className="sr-only @4xl/header:not-sr-only">{startFreshWords()}</span>
      </Button>
      <FreshStartDialog
        step={step}
        flow={flow}
        returnFocus={() => button.current?.focus({ preventScroll: true })}
      />
    </>
  )
}

/** Goes on with a stalled request in a new chat. Only Pi's own protocol tells the host enough of a
 *  chat for it, so other chats have no button. */
export function ChatFreshStartAction({
  target,
  sessionId,
  agent,
  onStarted
}: {
  target: RuntimeClientTarget
  sessionId: string
  agent: string
  onStarted: OpenChat | undefined
}): React.JSX.Element | null {
  const driver = useHostStructuredAgent(target, agent)?.driver
  const support = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_FRESH_START_RUNTIME_CAPABILITY
  )
  const draft = useStructuredAgentSessionLaunchDraft(sessionId)
  return driver === 'pi-rpc' && support === 'supported' && !draft && onStarted ? (
    <FreshStart key={sessionId} target={target} sessionId={sessionId} onStarted={onStarted} />
  ) : null
}
