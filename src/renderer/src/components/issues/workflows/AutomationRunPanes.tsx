import React from 'react'
import { SecuritySurface } from '@/components/ui/security-surface'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type {
  WorkflowEvent,
  WorkflowEventKind,
  WorkflowRunSummary,
  WorkflowSummary
} from '../../../../../shared/issues/workflows/workflow-run-types'
import { formatIssueAge } from '../issue-display'
import { AutomationRow } from './AutomationRow'
import { orderedHolds } from './issue-workflow-banner-model'
import { WORKFLOW_BADGE_WARNING_CLASS, workflowHoldText } from './workflow-run-text'
import type { WorkflowRunActions } from './workflow-run-actions'

type RunPaneProps = {
  runs: readonly WorkflowRunSummary[]
  actions: WorkflowRunActions
  onOpenRun: (runId: string) => void
}

function PaneList({
  slot,
  empty,
  children
}: {
  slot: string
  empty: string | null
  children: React.ReactNode
}): React.JSX.Element {
  return empty ? (
    <p data-slot={`${slot}-empty`} className="px-3 py-6 text-sm text-muted-foreground">
      {empty}
    </p>
  ) : (
    <ul data-slot={slot} className="flex flex-col">
      {children}
    </ul>
  )
}

/** Runs waiting for an approval, each with the plan it would approve; Approve sends the offer id on screen. */
export function AutomationPendingPane({
  runs,
  actions,
  onOpenRun
}: RunPaneProps): React.JSX.Element {
  return (
    <PaneList
      slot="automation-pending"
      empty={
        runs.length === 0
          ? translate('issues.workflows.automation.noPending', 'Nothing is waiting for approval.')
          : null
      }
    >
      {runs.map((run) => {
        const offer = run.offer
        const plan =
          offer?.plan?.summary ??
          translate(
            'issues.workflows.automation.approvalWait',
            'Waiting for your approval to continue'
          )
        return (
          <AutomationRow
            key={run.id}
            slot="automation-pending-row"
            issueId={run.issueId}
            title={run.issueTitle}
            detail={
              <>
                {translate(
                  'issues.workflows.automation.workflowAge',
                  '{{name}} · matched {{age}}',
                  {
                    name: run.workflowName,
                    age: formatIssueAge(run.createdAt)
                  }
                )}
                {' · '}
                <span className="font-medium text-foreground">{plan}</span>
                {offer?.replaces ? (
                  <>
                    {' · '}
                    {translate('issues.workflows.automation.planChanged', 'plan changed')}
                  </>
                ) : null}
              </>
            }
            onOpen={() => onOpenRun(run.id)}
            actions={
              <SecuritySurface>
                <div className="flex items-center gap-1.5">
                  {offer?.status === 'open' ? (
                    <Button
                      type="button"
                      size="xs"
                      disabled={actions.pendingId === offer.id}
                      onClick={() => void actions.approve(offer.id)}
                    >
                      {translate('issues.workflows.banner.approve', 'Approve')}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={actions.pendingId === run.id}
                    onClick={() => void actions.dismiss(run.id, offer?.id)}
                  >
                    {translate('issues.workflows.banner.dismiss', 'Dismiss')}
                  </Button>
                </div>
              </SecuritySurface>
            }
          />
        )
      })}
    </PaneList>
  )
}

/** Matches held for a branch, a pause or a chain limit; every hold is listed. */
export function AutomationHeldPane({ runs, actions, onOpenRun }: RunPaneProps): React.JSX.Element {
  return (
    <PaneList
      slot="automation-held"
      empty={
        runs.length === 0
          ? translate('issues.workflows.automation.noHeld', 'No matches are being held.')
          : null
      }
    >
      {runs.map((run) => {
        const holds = orderedHolds(run.holds)
        const abandoned = run.guard?.status === 'abandoned' && holds[0]?.reason === 'branch'
        const releasable = holds.some(
          (hold) => hold.reason === 'branch' || hold.reason === 'chain-depth'
        )
        return (
          <AutomationRow
            key={run.id}
            slot="automation-held-row"
            issueId={run.issueId}
            title={run.issueTitle}
            onOpen={() => onOpenRun(run.id)}
            detail={
              <>
                <span>{run.workflowName}</span>
                {holds.map((hold) => (
                  <span key={hold.reason} className="block truncate">
                    {workflowHoldText(hold, run)}
                  </span>
                ))}
              </>
            }
            badges={
              <Badge
                variant="outline"
                className={cn(
                  abandoned
                    ? 'border-destructive/50 text-destructive'
                    : WORKFLOW_BADGE_WARNING_CLASS
                )}
              >
                {abandoned
                  ? translate('issues.workflows.automation.branchAbandoned', 'Branch abandoned')
                  : translate('issues.workflows.automation.held', 'Held')}
              </Badge>
            }
            actions={
              <>
                {releasable ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={actions.pendingId === run.id}
                    onClick={() => void actions.release(run.id, abandoned ? 'against-base' : 'now')}
                  >
                    {abandoned
                      ? translate('issues.workflows.banner.releaseAgainstBase', 'Run against base')
                      : translate('issues.workflows.banner.release', 'Release now')}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={actions.pendingId === run.id}
                  onClick={() => void actions.dismiss(run.id)}
                >
                  {translate('issues.workflows.banner.dismiss', 'Dismiss')}
                </Button>
              </>
            }
          />
        )
      })}
    </PaneList>
  )
}

/** Approved runs waiting in line for a slot, in line order. */
export function AutomationQueuedPane({
  runs,
  workflows,
  actions,
  onOpenRun
}: RunPaneProps & { workflows: readonly WorkflowSummary[] }): React.JSX.Element {
  return (
    <PaneList
      slot="automation-queued"
      empty={
        runs.length === 0
          ? translate('issues.workflows.automation.noQueued', 'Nothing is waiting in line.')
          : null
      }
    >
      {runs.map((run) => {
        const workflow = workflows.find((candidate) => candidate.uid === run.workflowUid)
        return (
          <AutomationRow
            key={run.id}
            slot="automation-queued-row"
            issueId={run.issueId}
            title={run.issueTitle}
            onOpen={() => onOpenRun(run.id)}
            detail={
              <>
                {run.workflowName}
                {run.queuePosition !== null
                  ? ` · ${translate('issues.workflows.automation.queuePosition', 'number {{position}} in line', { position: run.queuePosition })}`
                  : ''}
                {workflow
                  ? ` · ${translate('issues.workflows.automation.workflowCap', '{{active}} of {{max}} slots in use', { active: workflow.active, max: workflow.maxActive })}`
                  : ''}
              </>
            }
            badges={
              <Badge variant="secondary">
                {translate('issues.workflows.automation.queued', 'Queued')}
              </Badge>
            }
            actions={
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={actions.pendingId === run.id}
                onClick={() => void actions.dismiss(run.id)}
              >
                {translate('issues.workflows.banner.remove', 'Remove from queue')}
              </Button>
            }
          />
        )
      })}
    </PaneList>
  )
}

/** Runs in progress; a run that needs attention sorts first and wears a warning badge. */
export function AutomationActivePane({ runs, onOpenRun }: RunPaneProps): React.JSX.Element {
  return (
    <PaneList
      slot="automation-active"
      empty={
        runs.length === 0
          ? translate('issues.workflows.automation.noActive', 'No workflow runs are in progress.')
          : null
      }
    >
      {runs.map((run) => (
        <AutomationRow
          key={run.id}
          slot="automation-active-row"
          issueId={run.issueId}
          title={run.issueTitle}
          highlighted={run.needsAttention !== null}
          detail={
            <>
              {translate(
                'issues.workflows.automation.step',
                '{{name}} · step {{index}} of {{count}}',
                { name: run.workflowName, index: run.stepIndex, count: run.stepCount }
              )}
              {run.resource ? ` · ${run.resource.label}` : ''}
              {run.state === 'waiting'
                ? ` · ${translate('issues.workflows.automation.waiting', 'waiting')}`
                : ''}
            </>
          }
          badges={
            run.needsAttention ? (
              <Badge variant="outline" className={WORKFLOW_BADGE_WARNING_CLASS}>
                {translate('issues.workflows.automation.needsAttention', 'Needs attention')}
              </Badge>
            ) : null
          }
          actions={
            <Button type="button" size="xs" variant="outline" onClick={() => onOpenRun(run.id)}>
              {translate('issues.workflows.banner.openRun', 'Open workflow run')}
            </Button>
          }
        />
      ))}
    </PaneList>
  )
}

const RECENT_KINDS: ReadonlySet<WorkflowEventKind> = new Set([
  'run-done',
  'run-failed',
  'dropped',
  'skipped',
  'canceled',
  'dismissed'
])

/** The recent outcomes worth a row: how each run or skipped match ended. */
export function recentOutcomeEvents(events: readonly WorkflowEvent[]): WorkflowEvent[] {
  return events.filter((event) => RECENT_KINDS.has(event.kind) && event.issueId !== null)
}

function outcomeBadge(kind: WorkflowEventKind): { label: string; className?: string } {
  switch (kind) {
    case 'run-done':
      return { label: translate('issues.workflows.automation.outcomeDone', 'Done') }
    case 'run-failed':
      return {
        label: translate('issues.workflows.automation.outcomeFailed', 'Failed'),
        className: 'border-destructive/50 text-destructive'
      }
    case 'dropped':
      return { label: translate('issues.workflows.automation.outcomeDropped', 'Dropped') }
    case 'skipped':
      return { label: translate('issues.workflows.automation.outcomeSkipped', 'Skipped') }
    case 'canceled':
      return { label: translate('issues.workflows.automation.outcomeCanceled', 'Canceled') }
    default:
      return { label: translate('issues.workflows.automation.outcomeDismissed', 'Dismissed') }
  }
}

/** How recent runs ended, newest first, each with the reason the host recorded. */
export function AutomationRecentPane({
  events,
  titleOf,
  onOpenRun
}: {
  events: readonly WorkflowEvent[]
  titleOf: (issueId: string) => string
  onOpenRun: (runId: string) => void
}): React.JSX.Element {
  const rows = recentOutcomeEvents(events)
  return (
    <PaneList
      slot="automation-recent"
      empty={
        rows.length === 0
          ? translate('issues.workflows.automation.noRecent', 'Nothing has finished recently.')
          : null
      }
    >
      {rows.map((event) => {
        const badge = outcomeBadge(event.kind)
        const runId = event.runId
        return (
          <AutomationRow
            key={event.id}
            slot="automation-recent-row"
            issueId={event.issueId ?? ''}
            title={titleOf(event.issueId ?? '')}
            detail={`${event.summary} · ${formatIssueAge(event.at)}`}
            onOpen={runId ? () => onOpenRun(runId) : undefined}
            badges={
              <Badge variant="outline" className={badge.className}>
                {badge.label}
              </Badge>
            }
          />
        )
      })}
    </PaneList>
  )
}
