import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { translate } from '@/i18n/i18n'
import type { Decision } from '../../../../../shared/fork-workstreams/workstream-decision-types'
import { isWithdrawnDecision, withdrawnDecisionLabel } from '../WorkstreamDecisionBatchRow'

const RULE_PRECEDENT_PREFIX = 'rule_'

function settledAnswer(decision: Decision): string | null {
  const { settlement } = decision
  if (!settlement) {
    return null
  }
  const options = decision.presented?.options ?? decision.options
  const option = settlement.optionId ? options.find((o) => o.id === settlement.optionId) : undefined
  return option?.label ?? settlement.text
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

function settlerLabel(decision: Decision): string {
  if (isWithdrawnDecision(decision)) {
    return withdrawnDecisionLabel()
  }
  const { settlement } = decision
  const time = formatTime(settlement?.at ?? decision.updatedAt)
  if (settlement?.by === 'liaison') {
    return settlement.precedentId?.startsWith(RULE_PRECEDENT_PREFIX)
      ? translate(
          'components.fork-workstreams.dashboard.settledByLiaisonRule',
          'liaison · from your rule {{time}}',
          { time }
        )
      : translate(
          'components.fork-workstreams.dashboard.settledByLiaison',
          'liaison · from your answer {{time}}',
          { time }
        )
  }
  return translate('components.fork-workstreams.dashboard.settledByYou', 'you · {{time}}', {
    time
  })
}

function WaitingRow({
  decision,
  workerLabels
}: {
  decision: Decision
  workerLabels: readonly string[]
}): React.JSX.Element {
  return (
    <li
      data-testid="decision-row"
      data-decision-state="waiting-on-you"
      className="flex items-center gap-2 py-1.5 text-sm"
    >
      <span className="min-w-0 flex-1">
        <span className="font-medium">{decision.presented?.question ?? decision.question}</span>
        {workerLabels.length > 0 ? (
          <span className="text-muted-foreground"> · {workerLabels.join(', ')}</span>
        ) : null}
      </span>
      <Badge variant="outline">
        {translate('components.fork-workstreams.dashboard.waitingOnYou', 'waiting on you')}
      </Badge>
    </li>
  )
}

function SettledRow({
  decision,
  onOpenDetail
}: {
  decision: Decision
  onOpenDetail: () => void
}): React.JSX.Element {
  const withdrawn = isWithdrawnDecision(decision)
  const answer = withdrawn ? null : settledAnswer(decision)
  const byLiaison = decision.settlement?.by === 'liaison' && !withdrawn
  return (
    <li
      data-testid="decision-row"
      data-decision-state="settled"
      className="flex items-center gap-2 py-1.5 text-sm"
    >
      <span className="min-w-0 flex-1">
        <span className="font-medium">{decision.presented?.question ?? decision.question}</span>
        {answer ? (
          <span className="text-muted-foreground">
            {' '}
            {translate('components.fork-workstreams.dashboard.settledAnswer', '→ {{answer}}', {
              answer
            })}
          </span>
        ) : null}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">{settlerLabel(decision)}</span>
      <Button type="button" variant="ghost" size="xs" onClick={onOpenDetail}>
        {byLiaison
          ? translate('components.fork-workstreams.dashboard.reopen', 'Reopen')
          : translate('components.fork-workstreams.dashboard.details', 'Details')}
      </Button>
    </li>
  )
}

/** Decisions waiting on you first, then the most recent settled ones with a way to reopen or inspect each. */
export function DecisionsCard({
  decisions,
  waitingCount,
  workerLabelsFor,
  onOpenDetail
}: {
  decisions: readonly Decision[]
  waitingCount: number
  workerLabelsFor: (decision: Decision) => readonly string[]
  onOpenDetail: (decisionId: string) => void
}): React.JSX.Element {
  return (
    <Card data-testid="decisions-card">
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle>
            {translate('components.fork-workstreams.dashboard.decisionsTitle', 'Decisions')}
          </CardTitle>
          {waitingCount > 0 ? (
            <Badge variant="secondary" data-testid="decisions-waiting-badge">
              {translate(
                'components.fork-workstreams.dashboard.decisionsWaiting',
                '{{count}} waiting',
                {
                  count: waitingCount
                }
              )}
            </Badge>
          ) : null}
        </div>
      </CardHeader>
      <CardContent>
        {decisions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {translate('components.fork-workstreams.dashboard.decisionsEmpty', 'No decisions yet.')}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {decisions.map((decision) =>
              decision.state === 'waiting-on-you' ? (
                <WaitingRow
                  key={decision.id}
                  decision={decision}
                  workerLabels={workerLabelsFor(decision)}
                />
              ) : (
                <SettledRow
                  key={decision.id}
                  decision={decision}
                  onOpenDetail={() => onOpenDetail(decision.id)}
                />
              )
            )}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
