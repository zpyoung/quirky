import React, { useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight, Eye, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import CommentMarkdown from '@/components/sidebar/CommentMarkdown'
import { cn } from '@/lib/utils'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { translate } from '@/i18n/i18n'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/app-keyboard-router'
import { hasVisibleOverlay } from '@/lib/visible-overlay'
import type { Automation, AutomationRun } from '../../../../shared/automations-types'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { AutomationRunPageFrame } from './AutomationRunPageFrame'
import { useFullAutomationRun } from './use-full-automation-run'
import type { SelectedAutomationRunHistoryOutcome } from './use-selected-automation-run-history'
import {
  RUN_START_DRIFT_LABEL_MS,
  getAutomationRunNeighbors,
  getAutomationRunStartedAt,
  getAutomationRunStepKey
} from './automation-run-neighbors'
import { getAutomationRunContent } from './automation-run-content'
import { formatAutomationRunLaunchSettings } from './fork-automation-launch-settings/automation-run-launch-display'
import type { AutomationRunViewState } from './automation-run-view-state'
import type { AutomationRunWorkspaceDisplay } from './automation-run-workspace-display'
import {
  AutomationRunErrorNotice,
  formatAutomationDateTime,
  formatAutomationDateTimeWithRelative,
  getAutomationRunStatusLabel,
  getAutomationRunStatusVariant
} from './automation-page-parts'

export function AutomationRunDetailsPage({
  automation,
  run: listedRun,
  runs,
  history,
  relativeNow,
  workspaceDisplay,
  viewState,
  canRerun,
  isRerunPending,
  onRerun,
  onOpenWorkspace,
  onSelectRun,
  onBack
}: {
  automation: Automation | null
  run: AutomationRun
  /** The automation's history, newest first; Newer and Older step through it. */
  runs: readonly AutomationRun[]
  /** The read that listed `run`; Details re-reads its full row through the same owner. */
  history: SelectedAutomationRunHistoryOutcome
  relativeNow: number
  workspaceDisplay: AutomationRunWorkspaceDisplay | null
  viewState: AutomationRunViewState | null
  canRerun: boolean
  isRerunPending: boolean
  onRerun: () => void
  onOpenWorkspace: () => void
  onSelectRun: (run: AutomationRun) => void
  onBack: () => void
}): React.JSX.Element {
  const full = useFullAutomationRun(listedRun, history)
  const run = full.run
  const { newer, older } = getAutomationRunNeighbors(runs, listedRun.id)
  const stepRef = useRef({ newer, older, onSelectRun })
  useEffect(() => {
    stepRef.current = { newer, older, onSelectRun }
  })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const step = getAutomationRunStepKey(event)
      if (!step || hasVisibleOverlay()) {
        return
      }
      const target = stepRef.current[step]
      if (target) {
        event.preventDefault()
        stepRef.current.onSelectRun(target)
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [])
  const startedAt = getAutomationRunStartedAt(run)
  const startedLate =
    startedAt !== null && Math.abs(startedAt - run.scheduledFor) >= RUN_START_DRIFT_LABEL_MS
  const stepLabel = {
    older: translate('auto.components.automations.runIdentity.olderRun', 'Older run'),
    newer: translate('auto.components.automations.runIdentity.newerRun', 'Newer run')
  }
  const runLaunchAgentId = run.launchSettings?.agentId
  const runLaunchAgentLabel =
    getAgentCatalog().find((agent) => agent.id === runLaunchAgentId)?.label ??
    (runLaunchAgentId ? structuredAgentLabel(runLaunchAgentId) : runLaunchAgentId)
  const runLaunchDisplay = runLaunchAgentLabel
    ? formatAutomationRunLaunchSettings(run.launchSettings, runLaunchAgentLabel)
    : null
  const content = getAutomationRunContent(run)
  return (
    <section className="flex min-h-0 flex-1 p-5">
      <AutomationRunPageFrame
        title={automation?.name ?? run.title}
        breadcrumbs={[
          ...(startedLate
            ? [
                translate(
                  'auto.components.automations.runIdentity.scheduledAt',
                  'Scheduled {{time}}',
                  {
                    time: formatAutomationDateTime(run.scheduledFor)
                  }
                ),
                translate('auto.components.automations.runIdentity.startedAt', 'Started {{time}}', {
                  time: formatAutomationDateTimeWithRelative(startedAt, relativeNow)
                })
              ]
            : [formatAutomationDateTimeWithRelative(run.scheduledFor, relativeNow)]),
          'Quirky',
          workspaceDisplay?.detailLabel ??
            translate('auto.components.automations.AutomationsPage.noWorkspace', 'No workspace'),
          ...(runLaunchDisplay ? [runLaunchDisplay.summary] : [])
        ]}
        detail={
          [
            run.outputSnapshot?.truncated
              ? translate(
                  'auto.components.automations.AutomationsPage.latestSavedOutput',
                  'Latest saved output'
                )
              : null,
            runLaunchDisplay?.agentArgs
          ]
            .filter((value): value is string => Boolean(value))
            .join(' · ') || null
        }
        statusLabel={getAutomationRunStatusLabel(run.status)}
        statusVariant={getAutomationRunStatusVariant(run.status)}
        actions={
          <>
            {/* Why: left reads as back in time, so Older sits left and Newer right. */}
            {(['older', 'newer'] as const).map((step) => {
              const target = step === 'newer' ? newer : older
              const Icon = step === 'newer' ? ChevronRight : ChevronLeft
              return (
                <Tooltip key={step}>
                  <TooltipTrigger asChild>
                    <span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={stepLabel[step]}
                        aria-keyshortcuts={step === 'newer' ? 'K' : 'J'}
                        disabled={!target}
                        onClick={() => target && onSelectRun(target)}
                      >
                        <Icon className="size-3.5" />
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={4}>
                    {stepLabel[step]}
                  </TooltipContent>
                </Tooltip>
              )
            })}
            {canRerun && automation ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isRerunPending}
                onClick={onRerun}
              >
                <RefreshCw className={cn('size-3.5', isRerunPending && 'animate-spin')} />
                {translate('auto.components.automations.AutomationsPage.295698292f', 'Rerun')}
              </Button>
            ) : null}
            {/* Why: a disabled button with nothing to open reads as broken; status and content explain the run. */}
            {viewState?.canOpen ? (
              <Button type="button" variant="outline" size="sm" onClick={onOpenWorkspace}>
                <Eye className="size-3.5" />
                {viewState.actionLabel}
              </Button>
            ) : null}
          </>
        }
        onBack={onBack}
      >
        {/* Why: saved terminal output otherwise hides why the run failed. */}
        {run.status === 'dispatch_failed' && run.error && content !== run.error ? (
          <AutomationRunErrorNotice
            className="mb-4"
            label={translate('auto.components.automations.AutomationsPage.runError', 'Error:')}
            error={run.error}
          />
        ) : null}
        {full.failed ? (
          <div role="alert" className="mb-4 flex items-center gap-2 text-sm text-muted-foreground">
            {translate(
              'auto.components.automations.AutomationsPage.fullOutputUnavailable',
              "Couldn't load the full output."
            )}
            <Button type="button" variant="outline" size="xs" onClick={full.retry}>
              {translate('auto.components.automations.AutomationsPage.retryFullOutput', 'Retry')}
            </Button>
          </div>
        ) : null}
        <CommentMarkdown
          variant="document"
          content={content}
          className="text-sm leading-relaxed text-foreground"
        />
      </AutomationRunPageFrame>
    </section>
  )
}
