import { useState } from 'react'
import { Loader2, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useNow } from '@/hooks/use-now'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { cn } from '@/lib/utils'
import { Card } from '../cards/Card'
import type { RenderItemOf } from '../chat-turns'
import {
  PEER_BORDER_CLASS,
  PEER_SWATCH_CLASS,
  PEER_TEXT_CLASS
} from '../consult/peer-color-classes'
import {
  peerCardPeerKey,
  shortModelName
} from '../../../../../shared/consult/consult-peer-card-facts'
import { peerFailureText, peerUsageText } from '../consult/peer-card-facts'
import { ChatMarkdown } from '../markdown'
import { useChatTurnEnv, type ConsultTurnEnv } from './chat-turn-env'
import { formatElapsed } from './elapsed'
import { useChatExecutionHostId } from './use-chat-execution-host-id'

type PeerCardItem = RenderItemOf<'peer-card'>

function cardLabel(body: PeerCardItem['body']): string {
  if (body.debate === null) {
    return translate('components.chat.consult.cardLabel', 'Peer')
  }
  return body.debate.check
    ? translate('components.chat.consult.cardCheckLabel', 'Check')
    : translate('components.chat.consult.cardRoundLabel', 'Round {{round}}', {
        round: body.debate.round
      })
}

/** The exact model id, effort and harness version, as far as the harness reported them. */
function provenanceText(
  peer: PeerCardItem['body']['peer'],
  executionHostId: string | undefined
): string {
  const harness = structuredAgentLabel(peer.agent, executionHostId)
  return [
    peer.model,
    peer.effort === null
      ? null
      : translate('components.chat.consult.provenanceEffort', 'effort {{effort}}', {
          effort: peer.effort
        }),
    peer.harnessVersion === null ? harness : `${harness} ${peer.harnessVersion}`
  ]
    .filter((part): part is string => part !== null)
    .join(' · ')
}

function PeerCardHeader({
  item,
  consult
}: {
  item: PeerCardItem
  consult: ConsultTurnEnv | undefined
}): React.JSX.Element {
  const { liveAgent } = useChatTurnEnv()
  const executionHostId = useChatExecutionHostId()
  const { body } = item
  const usage = peerUsageText(body.usage)
  const askedBy =
    body.askedBy === 'owner'
      ? translate('components.chat.consult.askedByYou', 'asked by you')
      : translate('components.chat.consult.askedByLead', 'asked by {{lead}}', {
          lead:
            body.askedByLabel ??
            (liveAgent === undefined
              ? translate('components.chat.consult.theLead', 'the lead')
              : structuredAgentLabel(liveAgent, executionHostId))
        })
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 text-xs">
      <span
        aria-hidden="true"
        className={cn('size-2 shrink-0 rounded-full', PEER_SWATCH_CLASS[body.peer.color])}
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className={cn('min-w-0 truncate font-medium', PEER_TEXT_CLASS[body.peer.color])}
          >
            {body.peer.name}
          </span>
        </TooltipTrigger>
        <TooltipContent>{body.peer.name}</TooltipContent>
      </Tooltip>
      <span className="min-w-0 shrink-[9999] truncate text-muted-foreground">{askedBy}</span>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            data-peer-provenance
            className="min-w-8 shrink-[9999] truncate font-mono text-muted-foreground"
          >
            {`${body.peer.agent}/${shortModelName(body.peer.model)}`}
          </span>
        </TooltipTrigger>
        <TooltipContent>{provenanceText(body.peer, executionHostId)}</TooltipContent>
      </Tooltip>
      {usage === null ? null : <span className="shrink-0 text-muted-foreground">{usage}</span>}
      <span className="flex-1" />
      {consult ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => consult.openPeerSession(body.peerSessionId, body.peer)}
        >
          {body.state === 'running'
            ? translate('components.chat.consult.watch', 'Watch')
            : translate('components.chat.consult.openSession', 'Open session')}
        </Button>
      ) : null}
    </div>
  )
}

function RunningBody({
  item,
  consult,
  peerKey
}: {
  item: PeerCardItem
  consult: ConsultTurnEnv | undefined
  peerKey: string | null
}): React.JSX.Element {
  const { body } = item
  const now = useNow(1000, true)
  const [stopping, setStopping] = useState(false)
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground" role="status">
      <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">
        {body.activity ?? translate('components.chat.consult.thinking', 'Thinking…')}
      </span>
      <span className="shrink-0 tabular-nums">{formatElapsed(now - body.startedAt)}</span>
      {consult && peerKey !== null ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={stopping}
          onClick={() => {
            setStopping(true)
            void consult.actions.stopPeer(body.consultId, peerKey).finally(() => setStopping(false))
          }}
        >
          {translate('components.chat.consult.stop', 'Stop')}
        </Button>
      ) : null}
    </div>
  )
}

function FailedBody({
  item,
  consult,
  peerKey
}: {
  item: PeerCardItem
  consult: ConsultTurnEnv | undefined
  peerKey: string | null
}): React.JSX.Element {
  const { body } = item
  const [retrying, setRetrying] = useState(false)
  const failure = body.failure
  return (
    <div className="flex flex-col gap-2" role="alert">
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span>
            {failure === null
              ? translate('components.chat.consult.failUnknown', 'The peer failed')
              : peerFailureText(failure)}
          </span>
          {failure !== null && failure.detail !== '' ? (
            <span className="text-xs text-muted-foreground">{failure.detail}</span>
          ) : null}
        </div>
      </div>
      {consult && peerKey !== null ? (
        <div className="flex flex-wrap gap-2 pl-6">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={retrying}
            onClick={() => {
              setRetrying(true)
              void consult.actions.retry(body.consultId, peerKey).finally(() => setRetrying(false))
            }}
          >
            {translate('components.chat.consult.retry', 'Retry')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function MarkOpenForm({
  onSubmit,
  onCancel
}: {
  onSubmit: (text: string) => Promise<boolean>
  onCancel: () => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        setSaving(true)
        void onSubmit(text.trim()).then((took) => {
          setSaving(false)
          if (took) {
            onCancel()
          }
        })
      }}
    >
      <Input
        autoFocus
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={translate(
          'components.chat.consult.markOpenPlaceholder',
          'What is still disputed? (optional)'
        )}
        aria-label={translate('components.chat.consult.markOpenLabel', 'Open point')}
      />
      <Button type="submit" size="xs" disabled={saving}>
        {translate('components.chat.consult.markOpen', 'Mark open')}
      </Button>
      <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
        {translate('components.chat.consult.cancel', 'Cancel')}
      </Button>
    </form>
  )
}

function SettledActions({
  item,
  consult,
  peerKey,
  continueToLead
}: {
  item: PeerCardItem
  consult: ConsultTurnEnv
  peerKey: string | null
  continueToLead: boolean
}): React.JSX.Element | null {
  const { body } = item
  const [marking, setMarking] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = (action: () => Promise<boolean>): void => {
    setBusy(true)
    void action().finally(() => setBusy(false))
  }
  if (marking) {
    return (
      <MarkOpenForm
        onSubmit={(text) => consult.actions.markOpen(item.itemId, text === '' ? undefined : text)}
        onCancel={() => setMarking(false)}
      />
    )
  }
  const markable = body.state === 'replied' || body.state === 'incomplete'
  return (
    <div className="flex flex-wrap items-center gap-2">
      {continueToLead ? (
        <Button
          type="button"
          size="xs"
          disabled={busy}
          onClick={() => run(() => consult.actions.continueToLead(body.consultId))}
        >
          {translate('components.chat.consult.continueToLead', 'Continue to lead')}
        </Button>
      ) : null}
      {markable ? (
        <Button type="button" variant="outline" size="xs" onClick={() => setMarking(true)}>
          {translate('components.chat.consult.markOpen', 'Mark open')}
        </Button>
      ) : null}
      {peerKey === null ? null : (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={busy}
          title={translate(
            'components.chat.consult.startFreshHint',
            'End this peer’s session; its next consult starts clean'
          )}
          onClick={() => run(() => consult.actions.startFresh(peerKey))}
        >
          {translate('components.chat.consult.startFresh', 'Start fresh')}
        </Button>
      )}
    </div>
  )
}

/**
 * One peer's verbatim reply to a consult or debate turn, attributed by name and color, with what
 * the owner can do about it: watch or stop it while it runs, retry it when it failed, and open its
 * session, start it fresh or mark a disagreement open once it settled.
 */
export function PeerCardRow({
  item,
  continueToLead
}: {
  item: PeerCardItem
  continueToLead: boolean
}): React.JSX.Element {
  const { consult, markdown } = useChatTurnEnv()
  const { body } = item
  const peerKey = peerCardPeerKey(body)
  const settled = body.state !== 'running'
  return (
    <div data-chat-row="peer-card" data-peer-state={body.state}>
      <Card
        label={cardLabel(body)}
        ariaLabel={translate('components.chat.consult.cardAria', 'Reply from {{peer}}', {
          peer: body.peer.name
        })}
        tone={body.state === 'failed' ? 'failing' : 'neutral'}
        accentClassName={PEER_BORDER_CLASS[body.peer.color]}
        header={<PeerCardHeader item={item} consult={consult} />}
      >
        <div className="flex flex-col gap-2">
          {body.modelChangedFrom === null ? null : (
            <p className="text-xs text-muted-foreground">
              {translate('components.chat.consult.modelChanged', '{{peer}} now uses {{model}}', {
                peer: body.peer.name,
                model: body.peer.model
              })}
            </p>
          )}
          {body.state === 'running' ? (
            <RunningBody item={item} consult={consult} peerKey={peerKey} />
          ) : body.state === 'failed' ? (
            <FailedBody item={item} consult={consult} peerKey={peerKey} />
          ) : (
            <ChatMarkdown
              text={body.reply ?? ''}
              onOpenLink={markdown.onOpenLink}
              assets={markdown.assets}
            />
          )}
          {body.state === 'incomplete' ? (
            <p className="text-xs text-muted-foreground">
              {body.failure?.reason === 'stopped'
                ? translate(
                    'components.chat.consult.incompleteStopped',
                    'Incomplete: you stopped it'
                  )
                : translate('components.chat.consult.incomplete', 'Incomplete')}
            </p>
          ) : null}
          {settled && consult ? (
            <SettledActions
              item={item}
              consult={consult}
              peerKey={peerKey}
              continueToLead={continueToLead}
            />
          ) : null}
        </div>
      </Card>
    </div>
  )
}
