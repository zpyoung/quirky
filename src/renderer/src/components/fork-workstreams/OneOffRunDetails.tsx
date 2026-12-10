import { ArrowLeft } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { StageStatus } from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import type {
  OneOffOutcome,
  Workstream,
  WorkstreamSummary
} from '../../../../shared/fork-workstreams/workstream-types'

/** The outcome shown on a run row and its details; null means the run is still active. */
export function oneOffOutcomeLabel(outcome: OneOffOutcome | null): string {
  switch (outcome) {
    case 'finished':
      return translate(
        'components.fork-workstreams.one-off-dialogs.runs.outcomeFinished',
        'Finished'
      )
    case 'stopped':
      return translate('components.fork-workstreams.one-off-dialogs.runs.outcomeStopped', 'Stopped')
    case 'worktree-removed':
      return translate(
        'components.fork-workstreams.one-off-dialogs.runs.outcomeWorktreeRemoved',
        'Worktree removed'
      )
    case null:
      return translate('components.fork-workstreams.one-off-dialogs.runs.outcomeActive', 'Running')
  }
}

/** The pipeline's name, read from a run named "<workspace label> · <pipeline>". */
export function oneOffPipelineName(run: Pick<WorkstreamSummary, 'name' | 'oneOff'>): string {
  const prefix = run.oneOff ? `${run.oneOff.workspaceLabel} · ` : ''
  return prefix !== '' && run.name.startsWith(prefix) ? run.name.slice(prefix.length) : run.name
}

function stageStatusLabel(status: StageStatus): string {
  switch (status) {
    case 'waiting':
      return translate(
        'components.fork-workstreams.one-off-dialogs.details.stageWaiting',
        'Not reached'
      )
    case 'open':
      return translate('components.fork-workstreams.one-off-dialogs.details.stageOpen', 'Open')
    case 'in-round':
      return translate(
        'components.fork-workstreams.one-off-dialogs.details.stageInRound',
        'In progress'
      )
    case 'checking-gate':
      return translate(
        'components.fork-workstreams.one-off-dialogs.details.stageCheckingGate',
        'Checking gate'
      )
    case 'waiting-on-you':
      return translate(
        'components.fork-workstreams.one-off-dialogs.details.stageWaitingOnYou',
        'Waiting on you'
      )
    case 'passed':
      return translate('components.fork-workstreams.one-off-dialogs.details.stagePassed', 'Passed')
    case 'skipped':
      return translate(
        'components.fork-workstreams.one-off-dialogs.details.stageSkipped',
        'Skipped'
      )
  }
}

/** Read-only record of an archived run: each stage with its status and handoff note, plus the PR link. */
export function OneOffRunDetails({
  workstream,
  onBack
}: {
  workstream: Workstream
  onBack: () => void
}): React.JSX.Element {
  const run = workstream.pipelineRun
  const oneOff = workstream.oneOff
  const prUrl = oneOff?.prUrl ?? null
  return (
    <div data-testid="one-off-run-details" className="min-w-0 space-y-3">
      <Button type="button" variant="ghost" size="sm" className="-ml-2" onClick={onBack}>
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        {translate('components.fork-workstreams.one-off-dialogs.details.back', 'Back to runs')}
      </Button>
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="min-w-0 truncate text-sm font-medium">{oneOffPipelineName(workstream)}</h3>
        <Badge variant="outline">{oneOffOutcomeLabel(oneOff?.outcome ?? null)}</Badge>
      </div>
      {oneOff && oneOff.goal !== '' ? (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">
            {translate('components.fork-workstreams.one-off-dialogs.details.goal', 'Goal')}
          </p>
          <p className="text-sm wrap-anywhere whitespace-pre-wrap">{oneOff.goal}</p>
        </div>
      ) : null}
      <div className="space-y-2">
        <p className="text-xs font-medium text-muted-foreground">
          {translate('components.fork-workstreams.one-off-dialogs.details.stages', 'Stages')}
        </p>
        <ol className="space-y-2">
          {(run?.definition.stages ?? []).map((stage, index) => {
            const state = run?.stages[stage.id]
            const note = state?.handoffNote?.trim() ?? ''
            return (
              <li
                key={stage.id}
                data-testid={`one-off-run-stage-${stage.id}`}
                className="space-y-1 rounded-md border border-border px-3 py-2"
              >
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="min-w-0 truncate">{`${index + 1} · ${stage.name}`}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {stageStatusLabel(state?.status ?? 'waiting')}
                  </span>
                </div>
                {note !== '' ? (
                  <p className="text-xs wrap-anywhere whitespace-pre-wrap text-muted-foreground">
                    {note}
                  </p>
                ) : state && state.status !== 'waiting' ? (
                  <p className="text-xs text-muted-foreground">
                    {translate(
                      'components.fork-workstreams.one-off-dialogs.details.noHandoff',
                      'No handoff note.'
                    )}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ol>
      </div>
      <p className="text-xs text-muted-foreground">
        {prUrl ? (
          <Button
            type="button"
            variant="link"
            className="h-auto p-0 text-xs"
            onClick={() => void window.api.shell.openUrl(prUrl)}
          >
            {translate(
              'components.fork-workstreams.one-off-dialogs.details.pr',
              'Open pull request'
            )}
          </Button>
        ) : (
          translate('components.fork-workstreams.one-off-dialogs.details.noPr', 'No pull request.')
        )}
      </p>
    </div>
  )
}
