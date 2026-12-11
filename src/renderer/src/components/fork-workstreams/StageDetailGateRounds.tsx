import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import type { WorkstreamStageSummary } from '@/fork-workstreams/workstream-selectors'
import { translate } from '@/i18n/i18n'
import { formatAgentTypeLabel } from '../../../../shared/agent-type-label'
import type {
  MemberGateCheckResult,
  MemberGateCheckStatus,
  StageSessionBinding
} from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import { stageGateLabel } from './dashboard/PipelineCard'

const K = 'components.fork-workstreams.pipelines.stageSheet'

const GATE_RESULT_BADGE: Record<
  MemberGateCheckStatus,
  { label: string; variant: 'outline' | 'destructive'; dot?: string }
> = {
  passed: {
    label: translate('auto.components.fork.workstreams.StageDetailGateRounds.1fa60b042d', 'passed'),
    variant: 'outline',
    dot: 'size-1.5 rounded-full bg-status-success'
  },
  failed: {
    label: translate('auto.components.fork.workstreams.StageDetailGateRounds.365c62c444', 'failed'),
    variant: 'destructive'
  },
  'check-error': {
    label: translate(
      'auto.components.fork.workstreams.StageDetailGateRounds.f9217b468a',
      'check error'
    ),
    variant: 'destructive'
  },
  'commit-first': {
    label: translate(
      'auto.components.fork.workstreams.StageDetailGateRounds.8b26a126ce',
      'commit first'
    ),
    variant: 'outline',
    dot: 'size-1.5 rounded-full bg-status-warning'
  },
  'member-busy': {
    label: translate(
      'auto.components.fork.workstreams.StageDetailGateRounds.76ceeac54a',
      'member busy'
    ),
    variant: 'outline',
    dot: 'size-1.5 rounded-full bg-status-warning'
  },
  'not-applicable': {
    label: translate(
      'auto.components.fork.workstreams.StageDetailGateRounds.dabf6255d7',
      "doesn't apply here"
    ),
    variant: 'outline',
    dot: 'size-1.5 rounded-full bg-status-warning'
  }
}

export function formatBindingHeader(binding: StageSessionBinding): string {
  return [formatAgentTypeLabel(binding.agent), binding.model].filter(Boolean).join(' · ')
}

/** Per-member gate check results and reviewer verdicts for a stage detail sheet. */
export function StageGateResultsCard({
  summary
}: {
  summary: WorkstreamStageSummary
}): React.JSX.Element {
  return (
    <Card data-testid="stage-gate-results">
      <CardHeader>
        <CardTitle>
          {translate(`${K}.gateResultsTitle`, 'Gate · {{gate}}', {
            gate: stageGateLabel(summary.stage)
          })}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-2 text-xs">
          {summary.state.gateResults.length > 0 ? (
            <div className="divide-y divide-border">
              {summary.state.gateResults.map((result: MemberGateCheckResult) => {
                const badge = GATE_RESULT_BADGE[result.status]
                return (
                  <div key={`${result.hostId}:${result.memberKey}`} className="space-y-1 py-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-medium text-foreground">
                        {result.memberKey}
                      </span>
                      <Badge variant={badge.variant}>
                        {badge.dot ? <span aria-hidden="true" className={badge.dot} /> : null}
                        {badge.label}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">{result.summary}</p>
                    {result.outputTail ? (
                      <pre className="scrollbar-sleek max-h-24 overflow-auto rounded border border-border bg-code-background p-2 font-mono text-2xs text-foreground">
                        {result.outputTail}
                      </pre>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}
          {summary.state.verdicts.length > 0 ? (
            <div className="divide-y divide-border">
              {summary.state.verdicts.map((verdict) => {
                const session = summary.state.sessions.find(
                  (c) => c.sessionId === verdict.bySessionId
                )
                return (
                  <div
                    key={`${verdict.bySessionId}:${verdict.memberKey}:${verdict.round}:${verdict.at}`}
                    className="space-y-1 py-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-medium text-foreground">
                        {verdict.memberKey}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge variant="outline">
                          <span
                            aria-hidden="true"
                            className={
                              verdict.status === 'pass'
                                ? 'size-1.5 rounded-full bg-status-success'
                                : 'size-1.5 rounded-full bg-status-warning'
                            }
                          />
                          {verdict.status === 'pass'
                            ? translate(
                                'auto.components.fork.workstreams.StageDetailGateRounds.7b2a4a350f',
                                'PASS'
                              )
                            : translate(
                                'auto.components.fork.workstreams.StageDetailGateRounds.c8c6695284',
                                'NEEDS_FIXES'
                              )}
                        </Badge>
                        <span className="text-muted-foreground">
                          {translate(
                            'auto.components.fork.workstreams.StageDetailGateRounds.5678a70557',
                            'round '
                          )}
                          {verdict.round}
                        </span>
                      </div>
                    </div>
                    <div className="text-muted-foreground">
                      {session ? formatBindingHeader(session) : verdict.bySessionId}
                      {verdict.relayedBy
                        ? translate(
                            'auto.components.fork.workstreams.StageDetailGateRounds.de5dc29c28',
                            ' (relayed)'
                          )
                        : ''}{' '}
                      · {verdict.summary}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : null}
          {summary.state.gateResults.length === 0 && summary.state.verdicts.length === 0 ? (
            <p className="text-muted-foreground">
              {translate(`${K}.gateResultsEmpty`, 'No gate checks run yet.')}
            </p>
          ) : null}
          {summary.state.reproTestModifiedByFix ? (
            <p className="text-status-warning-foreground">
              {translate(
                `${K}.reproModifiedNote`,
                'The locked reproduction test file was modified by Fix; the locked test still ran.'
              )}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  )
}

/** Round-by-round agent bindings and reviewer verdicts for a stage detail sheet. */
export function StageRoundsCard({
  summary
}: {
  summary: WorkstreamStageSummary
}): React.JSX.Element | null {
  if (!summary.stage.rounds && summary.state.rounds.length === 0) {
    return null
  }
  return (
    <Card data-testid="stage-rounds">
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <CardTitle>{translate(`${K}.roundsTitle`, 'Rounds')}</CardTitle>
          {summary.stage.rounds ? (
            <span className="text-xs text-muted-foreground">
              {summary.stage.rounds.mode === 'check-then-fix'
                ? translate(`${K}.roundCheckFix`, 'check → fix')
                : translate(`${K}.roundSingleAgent`, 'single agent')}
            </span>
          ) : null}
        </div>
      </CardHeader>
      <CardContent>
        <div className="space-y-2.5 text-xs">
          {summary.state.rounds.map((roundRecord) => {
            const roundSessions = summary.state.sessions.filter(
              (s) => s.round === roundRecord.round || roundRecord.sessionIds.includes(s.sessionId)
            )
            const roundVerdicts = summary.state.verdicts.filter(
              (v) => v.round === roundRecord.round
            )
            const inProgress =
              summary.state.round === roundRecord.round &&
              (summary.state.status === 'in-round' ||
                summary.state.status === 'open' ||
                summary.state.status === 'checking-gate')
            return (
              <div
                key={roundRecord.round}
                className="space-y-1 border-b border-border pb-2 last:border-b-0 last:pb-0"
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium text-foreground">
                    {translate(`${K}.roundHeading`, 'Round {{round}}', {
                      round: roundRecord.round
                    })}
                  </span>
                  {inProgress ? (
                    <Badge variant="outline">
                      <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
                      {translate(`${K}.roundInProgress`, 'in progress')}
                    </Badge>
                  ) : null}
                </div>
                {roundSessions.map((session) => (
                  <div key={session.sessionId} className="text-muted-foreground">
                    <span className="font-medium capitalize text-foreground">{session.role}:</span>{' '}
                    {formatBindingHeader(session)}
                  </div>
                ))}
                {roundVerdicts.map((verdict) => (
                  <div
                    key={`${verdict.bySessionId}:${verdict.memberKey}:${verdict.at}`}
                    className="text-muted-foreground"
                  >
                    {verdict.status === 'pass'
                      ? translate(
                          'auto.components.fork.workstreams.StageDetailGateRounds.7b2a4a350f',
                          'PASS'
                        )
                      : translate(
                          'auto.components.fork.workstreams.StageDetailGateRounds.c8c6695284',
                          'NEEDS_FIXES'
                        )}
                    {verdict.findingKeys.length > 0
                      ? ` · ${translate(`${K}.roundFindings`, '{{count}} findings', { count: verdict.findingKeys.length })}`
                      : ''}{' '}
                    — {verdict.summary}
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      </CardContent>
    </Card>
  )
}
