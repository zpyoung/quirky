import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  traceAmount,
  type TraceCostReport,
  type TraceRequest
} from '../../../../../shared/trace-cost'
import {
  basisWords,
  cacheReadWords,
  changeWords,
  placeWords,
  tokenCount,
  unpricedWords
} from './chat-cost-words'
import { ChatContextRow } from './ChatContextRow'
import { useChatCost } from './use-chat-cost'

function RequestList({
  title,
  requests,
  children
}: {
  title: string
  requests: readonly TraceRequest[]
  children: (request: TraceRequest) => ReactNode
}): React.JSX.Element | null {
  return requests.length === 0 ? null : (
    <div className="space-y-1">
      <h4 className="text-muted-foreground">{title}</h4>
      <ul className="space-y-2">
        {requests.map((request) => (
          <li key={request.id} className="space-y-0.5">
            {children(request)}
            <p className="text-muted-foreground">{placeWords(request)}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Loss({ cache }: TraceRequest): React.JSX.Element | null {
  return cache.state !== 'lost' ? null : (
    <>
      <p className="flex justify-between gap-3">
        <span>{changeWords(cache.explanation)}</span>
        <span className="shrink-0 tabular-nums">
          {tokenCount({ tokens: cache.lost, unknownRequests: 0 })}
        </span>
      </p>
      {cache.alsoChanged.length > 0 ? (
        <p className="text-muted-foreground">
          {translate('components.chat.context.cost.alsoChanged', 'Also: {{changes}}', {
            changes: cache.alsoChanged.map(changeWords).join('; ')
          })}
        </p>
      ) : null}
    </>
  )
}

function gapWords({
  total,
  childrenNotReported,
  turnsPartlyCollected,
  coverage
}: TraceCostReport): string[] {
  const silent = Math.max(
    ...[total.tokens.input, total.tokens.output].map((sum) => sum.unknownRequests)
  )
  return [
    ...(silent > 0
      ? [
          translate(
            'components.chat.context.cost.requestsSilent',
            'Requests that didn’t report all their tokens: {{number}}',
            { number: silent }
          )
        ]
      : []),
    ...(childrenNotReported > 0
      ? [
          translate(
            'components.chat.context.cost.childrenSilent',
            'Child agents that reported no usage: {{number}}',
            { number: childrenNotReported }
          )
        ]
      : []),
    ...(turnsPartlyCollected > 0
      ? [
          translate(
            'components.chat.context.cost.turnsPartly',
            'Turns that Observe collected only in part: {{number}}',
            { number: turnsPartlyCollected }
          )
        ]
      : []),
    ...(coverage.refused + coverage.removed + coverage.missing > 0
      ? [
          translate(
            'components.chat.context.cost.eventsMissing',
            'Observe is missing events of this project.'
          )
        ]
      : [])
  ]
}

function CostReport({ report }: { report: TraceCostReport }): React.JSX.Element {
  const { total, repeatedReads } = report
  const gaps = gapWords(report)
  return (
    <>
      <dl className="space-y-1 text-muted-foreground">
        <ChatContextRow
          label={translate('components.chat.context.cost.requests', 'Model requests')}
        >
          {total.requests.toLocaleString()}
        </ChatContextRow>
        <ChatContextRow label={translate('components.chat.context.cost.input', 'Input')}>
          {tokenCount(total.tokens.input)}
        </ChatContextRow>
        <ChatContextRow
          label={translate(
            'components.chat.context.cost.cacheRead',
            'Read from the provider’s cache'
          )}
        >
          {cacheReadWords(total)}
        </ChatContextRow>
        <ChatContextRow label={translate('components.chat.context.cost.output', 'Output')}>
          {tokenCount(total.tokens.output)}
        </ChatContextRow>
        {total.prices.map((price) => (
          <ChatContextRow
            key={JSON.stringify([price.currency, price.basis])}
            label={basisWords(price.basis)}
          >
            {traceAmount(price)}
          </ChatContextRow>
        ))}
        {total.unpriced.requests > 0 ? (
          <ChatContextRow
            label={translate('components.chat.context.cost.unpriced', 'Requests without a price')}
          >
            {unpricedWords(total.unpriced)}
          </ChatContextRow>
        ) : null}
        {repeatedReads.avoidable.reads > 0 ? (
          <ChatContextRow
            label={translate(
              'components.chat.context.cost.repeated',
              'Unchanged files read again ({{number}})',
              { number: repeatedReads.avoidable.reads }
            )}
          >
            {translate('components.chat.context.tokens', 'about {{number}} tokens', {
              number: repeatedReads.avoidable.tokens.toLocaleString()
            })}
          </ChatContextRow>
        ) : null}
      </dl>
      {gaps.length > 0 ? (
        <div className="text-muted-foreground">
          <p>{translate('components.chat.context.cost.tooLow', 'These sums can be too low.')}</p>
          {gaps.map((gap) => (
            <p key={gap}>{gap}</p>
          ))}
        </div>
      ) : null}
      <RequestList
        title={translate('components.chat.context.cost.increases', 'Largest increases in input')}
        requests={report.largestIncreases}
      >
        {({ inputGrowth }) => (
          <p className="tabular-nums">
            +{tokenCount({ tokens: Number(inputGrowth), unknownRequests: 0 })}
          </p>
        )}
      </RequestList>
      <RequestList
        title={translate(
          'components.chat.context.cost.losses',
          'Input that wasn’t read from the cache again'
        )}
        requests={report.recentLosses}
      >
        {(request) => <Loss {...request} />}
      </RequestList>
      <p className="text-muted-foreground">
        {translate(
          'components.chat.context.cost.note',
          'What’s listed with an increase or a loss happened at the same time, which doesn’t prove it was the cause. Estimates aren’t what you’re billed.'
        )}
      </p>
    </>
  )
}

/** What the chat cost and where prompt reuse was lost, from the events that Observe keeps. */
export function ChatContextCost({
  target,
  sessionId,
  turn
}: {
  target: RuntimeClientTarget
  sessionId: string
  turn: string
}): React.JSX.Element {
  const { cost, reload } = useChatCost(target, sessionId, turn)
  const status = (words: string) => (
    <p role="status" className="text-muted-foreground">
      {words}
    </p>
  )
  const content = (): React.JSX.Element => {
    switch (cost?.status) {
      case undefined:
        return status(translate('components.chat.context.cost.loading', 'Loading costs…'))
      case 'older-host':
        return status(
          translate(
            'components.chat.context.cost.olderHost',
            'Update Quirky on this chat’s computer to see costs.'
          )
        )
      case 'failed':
        return (
          <div role="alert" className="flex items-center justify-between gap-2">
            <span className="text-destructive">
              {translate('components.chat.context.cost.failed', 'Quirky couldn’t load the costs.')}
            </span>
            <Button type="button" variant="outline" size="xs" onClick={reload}>
              {translate('components.chat.context.retry', 'Retry')}
            </Button>
          </div>
        )
      case 'not-observed':
        return status(
          translate(
            'components.chat.context.cost.notObserved',
            'Observe isn’t collecting this chat, so its costs aren’t known. Turn it on for the project with “{{command}}”.',
            { command: 'quirky observe enable' }
          )
        )
      case 'report':
        return cost.report.total.requests > 0 ? (
          <CostReport report={cost.report} />
        ) : (
          status(
            translate(
              'components.chat.context.cost.none',
              'Observe hasn’t collected a model request of this chat yet.'
            )
          )
        )
    }
  }
  const title = translate('components.chat.context.cost.title', 'Cost and prompt reuse')
  return (
    <section
      aria-label={title}
      className="space-y-2 border-t border-border pt-4 text-xs"
      data-chat-context-cost={cost?.status ?? 'loading'}
    >
      <h3 className="text-sm font-medium">{title}</h3>
      {content()}
    </section>
  )
}
