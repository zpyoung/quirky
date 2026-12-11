import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { BotItemStatus } from '../../../../shared/bots/bot-types'
import type { BotsItemResult } from '../../../../shared/rpc-contract/bots-params'
import { reopenBotSettlement, resumeBotItem } from './use-bots-state'

function when(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

function SettledBotAnswer({
  itemId,
  answer
}: {
  itemId: string
  answer: string
}): React.JSX.Element {
  const [status, setStatus] = useState<'idle' | 'busy' | 'reopened'>('idle')
  const reopen = () => {
    setStatus('busy')
    void reopenBotSettlement(itemId)
      .then(() => setStatus('reopened'))
      .catch((error: unknown) => {
        setStatus('idle')
        toast.error(error instanceof Error ? error.message : String(error))
      })
  }
  return (
    <div className="flex min-w-0 flex-1 items-start gap-2">
      <span className="min-w-0 flex-1 whitespace-pre-wrap">
        {translate('components.avatar.bots.settledAnswer', 'Settled by the bot: {{answer}}', {
          answer
        })}
      </span>
      {status === 'reopened' ? (
        <span className="text-muted-foreground">
          {translate('components.avatar.bots.reopened', 'Reopened')}
        </span>
      ) : (
        <Button variant="outline" size="xs" onClick={reopen} disabled={status === 'busy'}>
          {translate('components.avatar.bots.reopen', 'Reopen')}
        </Button>
      )}
    </div>
  )
}

/** One item: what it is, what it waits on, its activity, and the journal line written on close. */
export function BotItemView(props: {
  detail: BotsItemResult | null
  statusLabel: (status: BotItemStatus) => string
}): React.JSX.Element {
  const { detail } = props
  if (detail === null) {
    return (
      <p className="px-2 text-xs text-muted-foreground">
        {translate('components.avatar.bots.loading', 'Loading…')}
      </p>
    )
  }
  const { item, activity, waits } = detail
  const journal = activity.findLast((entry) => entry.kind === 'journal')
  const pendingWait = waits.find((wait) => wait.state === 'pending')
  return (
    <div className="flex flex-col gap-3 px-2 text-xs" data-testid="bot-item-view">
      <header className="sticky top-0 flex flex-col gap-0.5 bg-background pb-1">
        <div className="text-muted-foreground">
          {translate('components.avatar.bots.itemHeader', 'Item {{number}} · {{status}}', {
            number: item.number,
            status: props.statusLabel(item.status)
          })}
        </div>
        <h3 className="text-sm font-medium">{item.title}</h3>
      </header>
      {detail.outsider === undefined ? null : (
        <section className="flex flex-col gap-1 rounded-md border p-2">
          <p className="font-medium">
            {translate(
              'components.avatar.bots.outsider',
              'Started by {{sender}} · outsider floor',
              { sender: detail.outsider.sender }
            )}
          </p>
          <pre className="max-h-48 overflow-auto scrollbar-sleek whitespace-pre-wrap break-words font-mono">
            {detail.outsider.text}
          </pre>
        </section>
      )}
      {item.question !== null && item.status === 'needs-you' ? (
        <div
          className="flex flex-col gap-2 rounded-md border border-border p-2"
          data-testid="bot-item-question"
        >
          <p className="whitespace-pre-wrap">{item.question}</p>
          {item.cappedAt !== null ? (
            <Button
              size="xs"
              variant="outline"
              className="self-start"
              onClick={() => void resumeBotItem(item.id)}
            >
              {translate('components.avatar.bots.resumeItem', 'Resume with fresh limits')}
            </Button>
          ) : (
            <p className="text-muted-foreground">
              {translate(
                'components.avatar.bots.alsoInAvatar',
                "Also in the avatar's batch and Needs you; answering anywhere clears it."
              )}
            </p>
          )}
        </div>
      ) : null}
      {item.status === 'waiting' ? (
        <p data-testid="bot-item-wait">
          {translate('components.avatar.bots.waitingOn', 'Waiting until {{what}}', {
            what: item.waitingOn ?? '…'
          })}
          {pendingWait === undefined ? null : (
            <span className="text-muted-foreground"> · {when(pendingWait.dueAt)}</span>
          )}
        </p>
      ) : null}
      {item.status === 'watching' && item.waitingOn !== null ? (
        <p data-testid="bot-item-watching">
          {translate('components.avatar.bots.watchingOn', 'Watching: {{what}}', {
            what: item.waitingOn
          })}
        </p>
      ) : null}
      {journal !== undefined ? (
        <pre
          data-testid="bot-item-journal"
          className="whitespace-pre-wrap rounded-md bg-muted/40 px-2 py-1 font-mono text-2xs"
        >
          {journal.text}
        </pre>
      ) : null}
      <section className="flex flex-col gap-1">
        <h4 className="font-medium text-muted-foreground">
          {translate('components.avatar.bots.activity', 'Activity')}
        </h4>
        <ol className="flex flex-col gap-1">
          {activity.map((entry) => (
            <li key={entry.id} className="flex gap-2">
              <span className="shrink-0 text-muted-foreground">{when(entry.at)}</span>
              {entry.settledItemId === undefined ? (
                <span className="min-w-0 flex-1 whitespace-pre-wrap">{entry.text}</span>
              ) : (
                <SettledBotAnswer itemId={entry.settledItemId} answer={entry.text} />
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}
