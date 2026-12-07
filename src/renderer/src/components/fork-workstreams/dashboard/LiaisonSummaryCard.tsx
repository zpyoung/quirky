import { useState } from 'react'
import { AlertTriangle, Clock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { selectWorkstreamLiaisonSummaryCapable } from '@/fork-workstreams/liaison-summary-selectors'
import { useNow } from '@/hooks/use-now'
import { translate } from '@/i18n/i18n'
import { formatShortTimeAgo } from '@/lib/short-time-ago'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import {
  changedSummaryParts,
  summaryStamp
} from '../../../../../shared/fork-workstreams/liaison-summary-stamp'
import type { LiaisonSummaryStamp } from '../../../../../shared/fork-workstreams/liaison-summary-types'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { DecisionActionError, useWorkstreamMutationAction } from '../WorkstreamDecisionBatchRow'
import { SummaryHistorySheet } from './SummaryHistorySheet'
import { SUMMARY_PARTS, summaryPartLabel } from './summary-part-labels'

const AGE_TICK_MS = 60_000

function ageLabel(writtenAt: string, now: number): string {
  const age = formatShortTimeAgo(Date.parse(writtenAt), now)
  return age === 'now'
    ? translate('components.fork-workstreams.dashboard.summaryAgeNow', 'just now')
    : translate('components.fork-workstreams.dashboard.summaryAge', '{{age}} ago', { age })
}

function StampText({ stamp, now }: { stamp: LiaisonSummaryStamp; now: number }): React.JSX.Element {
  if (stamp.kind === 'none') {
    return (
      <span data-testid="summary-stamp" data-stamp="none" className="text-muted-foreground">
        {translate('components.fork-workstreams.dashboard.summaryNone', 'no summary yet')}
      </span>
    )
  }
  const age = ageLabel(stamp.writtenAt, now)
  if (stamp.kind === 'stale') {
    return (
      <span
        data-testid="summary-stamp"
        data-stamp="stale"
        className="inline-flex items-center gap-1 text-destructive"
      >
        <AlertTriangle className="size-3" aria-hidden="true" />
        {translate(
          'components.fork-workstreams.dashboard.summaryStale',
          'liaison isn’t running · last updated {{age}}',
          { age }
        )}
      </span>
    )
  }
  if (stamp.kind === 'behind') {
    return (
      <span
        data-testid="summary-stamp"
        data-stamp="behind"
        className="inline-flex items-center gap-1 text-status-warning-foreground"
      >
        <Clock className="size-3" aria-hidden="true" />
        {translate(
          'components.fork-workstreams.dashboard.summaryBehind',
          'liaison · updated {{age}} · behind a newer orchestrator report',
          { age }
        )}
      </span>
    )
  }
  return (
    <span data-testid="summary-stamp" data-stamp="fresh" className="text-muted-foreground">
      {translate(
        'components.fork-workstreams.dashboard.summaryFresh',
        'liaison · updated {{age}}',
        {
          age
        }
      )}
    </span>
  )
}

function SummaryBody({ workstream }: { workstream: Workstream }): React.JSX.Element {
  const now = useNow(AGE_TICK_MS)
  const [historyOpen, setHistoryOpen] = useState(false)
  const action = useWorkstreamMutationAction(workstream.id)
  const versions = workstream.liaisonSummaries ?? []
  const latest = versions.at(-1) ?? null
  const changed = changedSummaryParts(versions, workstream.liaisonSummarySeenVersion ?? 0)
  const stamp = summaryStamp({
    latest,
    lastOrchestratorReportAt: workstream.lastOrchestratorReportAt ?? null,
    liaisonRunning: workstream.liaison?.state !== 'stopped'
  })

  return (
    <Card data-testid="liaison-summary-card">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <CardTitle>
            {translate('components.fork-workstreams.dashboard.summaryTitle', 'Summary')}
          </CardTitle>
          <span className="flex-1" />
          <span className="flex items-center gap-2 text-xs">
            <StampText stamp={stamp} now={now} />
            {versions.length >= 2 ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-testid="summary-history-open"
                onClick={() => setHistoryOpen(true)}
              >
                {translate('components.fork-workstreams.dashboard.summaryHistory', 'History')}
              </Button>
            ) : null}
          </span>
        </div>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-3">
          {latest === null ? (
            <p data-testid="summary-empty" className="text-sm text-muted-foreground">
              {translate(
                'components.fork-workstreams.dashboard.summaryEmpty',
                'The liaison writes a summary after the orchestrator’s first report.'
              )}
            </p>
          ) : (
            <>
              <div
                data-testid="summary-changes"
                className="flex items-center gap-2 text-xs text-muted-foreground"
              >
                {changed.length > 0 ? (
                  <>
                    <span>
                      {translate(
                        'components.fork-workstreams.dashboard.summaryChanged',
                        '{{count}} changes since you looked',
                        { count: changed.length }
                      )}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={action.pending}
                      onClick={() => {
                        void action.run('summaryMarkSeen', {
                          id: workstream.id,
                          version: latest.version
                        })
                      }}
                    >
                      {translate(
                        'components.fork-workstreams.dashboard.summaryMarkSeen',
                        'Mark seen'
                      )}
                    </Button>
                  </>
                ) : (
                  <span>
                    {translate(
                      'components.fork-workstreams.dashboard.summaryUpToDate',
                      'Up to date'
                    )}
                  </span>
                )}
              </div>
              <DecisionActionError error={action.error} />
              {SUMMARY_PARTS.map((part) => {
                const isChanged = changed.includes(part)
                return (
                  <div
                    key={part}
                    data-testid="summary-part"
                    data-part={part}
                    data-changed={isChanged ? 'true' : undefined}
                    className={cn(
                      'flex flex-col gap-0.5 border-l-2 border-transparent pl-3 text-sm',
                      isChanged && 'border-primary bg-accent/50'
                    )}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      {summaryPartLabel(part)}
                      {isChanged ? (
                        <span className="text-3xs uppercase tracking-wide text-primary">
                          {translate(
                            'components.fork-workstreams.dashboard.summaryPartChanged',
                            'changed'
                          )}
                        </span>
                      ) : null}
                    </span>
                    {latest[part] === '' ? (
                      <span className="text-muted-foreground">
                        {translate(
                          'components.fork-workstreams.dashboard.summaryRisksNone',
                          'None'
                        )}
                      </span>
                    ) : (
                      <span className="whitespace-pre-wrap">{latest[part]}</span>
                    )}
                  </div>
                )
              })}
            </>
          )}
        </div>
      </CardContent>
      {historyOpen ? (
        <SummaryHistorySheet versions={versions} onClose={() => setHistoryOpen(false)} />
      ) : null}
    </Card>
  )
}

/**
 * The liaison's three-part summary with its trust stamp, what changed since you last marked it
 * seen, and its history. Renders nothing when the liaison is off or the owning host never writes
 * summaries, so a host without the capability shows no placeholder.
 */
export function LiaisonSummaryCard({
  workstream
}: {
  workstream: Workstream
}): React.JSX.Element | null {
  const capable = useAppStore((state) => selectWorkstreamLiaisonSummaryCapable(state, workstream))
  if (!capable || workstream.settings.liaisonEnabled !== true) {
    return null
  }
  return <SummaryBody workstream={workstream} />
}
