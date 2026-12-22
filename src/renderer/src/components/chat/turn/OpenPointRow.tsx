import { useState } from 'react'
import { CircleDot } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import type { RenderItemOf } from '../chat-turns'
import type { OpenPointResolution } from '../consult/use-consult'
import { useChatTurnEnv } from './chat-turn-env'
import { useChatExecutionHostId } from './use-chat-execution-host-id'

type OpenPointItem = RenderItemOf<'open-point'>

function resolvedWords(body: OpenPointItem['body'], lead: string): string {
  switch (body.state) {
    case 'sided-lead':
      return translate('components.chat.consult.sidedWith', 'Resolved: you sided with {{side}}', {
        side: lead
      })
    case 'sided-peer':
      return translate('components.chat.consult.sidedWith', 'Resolved: you sided with {{side}}', {
        side: body.peerName
      })
    case 'dismissed':
    case 'open':
      return translate('components.chat.consult.openPointDismissed', 'Open point dismissed by you')
  }
}

/**
 * A disagreement between the lead and a peer that stays in the chat until the owner sides with one
 * of them or dismisses it; resolved, it reads as one quiet line. Resolving never starts a turn.
 */
export function OpenPointRow({ item }: { item: OpenPointItem }): React.JSX.Element {
  const { consult, liveAgent } = useChatTurnEnv()
  const executionHostId = useChatExecutionHostId()
  const [busy, setBusy] = useState(false)
  const { body } = item
  const lead =
    liveAgent === undefined
      ? translate('components.chat.consult.theLead', 'the lead')
      : structuredAgentLabel(liveAgent, executionHostId)
  if (body.state !== 'open') {
    return (
      <div
        data-chat-row="open-point"
        data-open-point-state={body.state}
        className="flex min-w-0 items-center gap-2 text-xs text-chat-foreground-faint"
      >
        <span className="min-w-0 truncate" title={body.text}>
          {body.text}
        </span>
        <span className="shrink-0">{resolvedWords(body, lead)}</span>
      </div>
    )
  }
  const resolve = (resolution: OpenPointResolution): void => {
    if (!consult) {
      return
    }
    setBusy(true)
    void consult.actions.resolve(body.openPointId, resolution).finally(() => setBusy(false))
  }
  return (
    <div
      role="group"
      aria-label={translate('components.chat.consult.openPointAria', 'Open point')}
      data-chat-row="open-point"
      data-open-point-state="open"
      className="flex flex-col gap-2 rounded-lg border border-dashed border-border bg-card px-3 py-2 text-sm text-card-foreground"
    >
      <div className="flex items-start gap-2">
        <CircleDot className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            {translate('components.chat.consult.openLabel', 'Open')}
          </span>
          <span className="[overflow-wrap:anywhere]">{body.text}</span>
        </div>
      </div>
      {consult ? (
        <div className="flex flex-wrap gap-2 pl-6">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => resolve('sided-lead')}
          >
            {translate('components.chat.consult.sideWith', 'Side with {{side}}', { side: lead })}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => resolve('sided-peer')}
          >
            {translate('components.chat.consult.sideWith', 'Side with {{side}}', {
              side: body.peerName
            })}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => resolve('dismissed')}
          >
            {translate('components.chat.consult.dismiss', 'Dismiss')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
