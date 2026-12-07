import { useState } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { sendConsultRoute } from '@/components/chat/consult/consult-route-send'
import { useConsult } from '@/components/chat/consult/use-consult'
import { sendStructuredAgentSessionMessage } from '@/components/native-chat/structured-agent-session-message-sender'
import { useStructuredAgentSessionRead } from '@/components/native-chat/use-structured-agent-session-read'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { selectLiaisonState } from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { consultSendRoute } from '../../../../../shared/consult/consult-send-route'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { useLiaisonEnable } from './use-liaison-enable'
import { useLiaisonLatestReply } from './use-liaison-latest-reply'
import { useWorkstreamSessionTab } from './use-workstream-session-tab'

function LatestReply({
  sessionId,
  target
}: {
  sessionId: string
  target: RuntimeClientTarget
}): React.JSX.Element | null {
  const setTab = useAppStore((state) => state.setWorkstreamDashboardTab)
  const reply = useLiaisonLatestReply(sessionId, target)
  if (reply === null) {
    return null
  }
  return (
    <p className="flex min-w-0 items-baseline gap-2 text-sm" data-testid="composer-latest-reply">
      <span className="line-clamp-2 min-w-0 flex-1">
        <span className="font-medium">
          {translate('components.fork-workstreams.dashboard.composerLatestLabel', 'Liaison:')}
        </span>{' '}
        {reply}
      </span>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="shrink-0"
        onClick={() => setTab('liaison')}
      >
        {translate('components.fork-workstreams.dashboard.composerOpenChat', 'Open chat →')}
      </Button>
    </p>
  )
}

function AskInput({
  sessionId,
  target
}: {
  sessionId: string
  target: RuntimeClientTarget
}): React.JSX.Element {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const { state } = useStructuredAgentSessionRead({
    sessionId,
    target,
    isVisible: true,
    isViewed: false
  })
  const consult = useConsult({ sessionId, target, fence: state.fence })
  const trimmed = text.trim()
  const label = translate('components.fork-workstreams.dashboard.composerLabel', 'Ask the liaison')
  const notSent = translate(
    'components.fork-workstreams.dashboard.composerSendFailed',
    'Not sent. Your message is still here; try again.'
  )

  const send = (): void => {
    if (trimmed === '' || sending) {
      return
    }
    const route = consult.served ? consultSendRoute(trimmed, false) : null
    if (route) {
      setError(null)
      const routed = sendConsultRoute({
        route,
        text: trimmed,
        images: [],
        actions: consult.actions,
        onError: setError
      })
      if (routed === false) {
        return
      }
      setSending(true)
      // a refusal is already a toast, so the kept text needs no second notice
      void routed.then((took) => {
        setSending(false)
        if (took) {
          setText('')
        }
      })
      return
    }
    const sent = sendStructuredAgentSessionMessage({
      sessionId,
      target,
      text: trimmed,
      callerKeepsText: true
    })
    if (sent === null) {
      setError(notSent)
      return
    }
    setError(null)
    setSending(true)
    void sent.outcome.then((outcome) => {
      setSending(false)
      if (outcome === 'recorded') {
        setText('')
      } else {
        setError(notSent)
      }
    })
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <Input
          value={text}
          disabled={sending}
          aria-label={label}
          placeholder={translate(
            'components.fork-workstreams.dashboard.composerPlaceholder',
            'Ask the liaison…'
          )}
          className="min-w-0 flex-1"
          data-testid="docked-composer-input"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              send()
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          disabled={sending || trimmed === ''}
          aria-label={translate('components.fork-workstreams.dashboard.composerSend', 'Send')}
          onClick={send}
        >
          <CornerDownLeft aria-hidden="true" />
        </Button>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

function ComposerNotice({
  testId,
  text,
  children
}: {
  testId: string
  text: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      data-testid={testId}
      className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm"
    >
      <span className="min-w-0 flex-1 text-muted-foreground">{text}</span>
      {children}
    </div>
  )
}

/**
 * The Dashboard's "Ask the liaison" line: the liaison's newest reply above a one-line input that
 * sends to the liaison session, or, on a host that serves consults, to the liaison's consult or
 * debate when the draft names a peer with `@@` or starts with `/debate`. While the liaison is off or
 * stopped the input is replaced, so nothing typed here reaches another chat.
 */
export function DockedLiaisonComposer({
  workstream
}: {
  workstream: Workstream
}): React.JSX.Element {
  const liaisonState = useAppStore((state) => selectLiaisonState(state, workstream.id))
  const setTab = useAppStore((state) => state.setWorkstreamDashboardTab)
  const sessionId = workstream.liaison?.agentSessionId ?? null
  const { target } = useWorkstreamSessionTab(workstream, sessionId)
  const turnOn = useLiaisonEnable(workstream.id, 'turn-on')
  const restart = useLiaisonEnable(workstream.id, 'restart')

  if (liaisonState === 'disabled') {
    return (
      <ComposerNotice
        testId="docked-composer-off"
        text={translate(
          'components.fork-workstreams.dashboard.composerOff',
          'The liaison is off for this workstream. Decisions come to you one at a time.'
        )}
      >
        <Button type="button" size="sm" disabled={turnOn.pending} onClick={turnOn.enable}>
          {translate('components.fork-workstreams.dashboard.composerTurnOn', 'Turn on')}
        </Button>
      </ComposerNotice>
    )
  }
  if (liaisonState === 'stopped') {
    return (
      <ComposerNotice
        testId="docked-composer-down"
        text={translate(
          'components.fork-workstreams.dashboard.composerDown',
          'The liaison isn’t running. Nothing you type is sent until it’s back.'
        )}
      >
        <Button type="button" size="sm" disabled={restart.pending} onClick={restart.enable}>
          {translate('components.fork-workstreams.dashboard.restartLiaison', 'Restart liaison')}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setTab('orchestrator')}>
          {translate(
            'components.fork-workstreams.dashboard.composerOrchestratorLink',
            'Orchestrator'
          )}
        </Button>
      </ComposerNotice>
    )
  }
  return (
    <div data-testid="docked-composer" className="flex flex-col gap-2">
      {sessionId && target ? <LatestReply sessionId={sessionId} target={target} /> : null}
      {sessionId && target ? (
        <AskInput key={sessionId} sessionId={sessionId} target={target} />
      ) : (
        <p className="text-sm text-muted-foreground">
          {translate(
            'components.fork-workstreams.dashboard.chatStarting',
            'The liaison is starting…'
          )}
        </p>
      )}
    </div>
  )
}
