import React, { useEffect, useState } from 'react'
import { ChevronRight, CircleAlert, Clock, TriangleAlert, Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { SecuritySurface } from '@/components/ui/security-surface'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { issueWorkflowsRunsList } from '@/runtime/runtime-issue-workflows-client'
import { useAppStore } from '@/store'
import type { IssueRecord } from '../../../../../shared/issues/issue-types'
import {
  WORKFLOW_RUN_STATES,
  type WorkflowRunSummary
} from '../../../../../shared/issues/workflows/workflow-run-types'
import { formatIssueAge } from '../issue-display'
import {
  issueBannerModel,
  orderedHolds,
  selectIssueBannerRuns,
  type IssueBannerAction,
  type IssueBannerKind,
  type IssueBannerTone
} from './issue-workflow-banner-model'
import { useWorkflowEditorTarget } from './workflow-editor-target'
import { useOpenAutomationRoute, useWorkflowRunActions } from './workflow-run-actions'
import { workflowHoldText } from './workflow-run-text'

const RUNS_PER_ISSUE = 20

const TONE_CLASS: Record<IssueBannerTone, string> = {
  accent: 'border-primary/40 bg-card',
  warning:
    'border-status-warning-border bg-status-warning-background text-status-warning-foreground',
  destructive: 'border-destructive/50 bg-destructive/10',
  muted: 'border-border bg-muted/30',
  success: 'border-status-info-border bg-status-info-background'
}

function BannerIcon({ tone }: { tone: IssueBannerTone }): React.JSX.Element {
  const className = 'mt-0.5 size-4 shrink-0'
  if (tone === 'warning') {
    return <TriangleAlert className={className} />
  }
  if (tone === 'destructive') {
    return <CircleAlert className={cn(className, 'text-destructive')} />
  }
  return tone === 'muted' ? <Clock className={className} /> : <Workflow className={className} />
}

type BannerCopy = { headline: string; detail: string | null }

function stepLine(run: WorkflowRunSummary): { name: string; index: number; count: number } {
  return { name: run.workflowName, index: run.stepIndex, count: run.stepCount }
}

function bannerCopy(kind: IssueBannerKind, run: WorkflowRunSummary): BannerCopy {
  const name = run.workflowName
  const holds = orderedHolds(run.holds)
  const firstHold = holds[0]
  const branch = run.guard?.branch ?? firstHold?.detail ?? ''
  switch (kind) {
    case 'pending': {
      const plan = run.offer?.plan?.summary ?? ''
      return {
        headline: translate(
          'issues.workflows.banner.pending',
          'Workflow {{name}} wants to start: {{plan}}',
          { name, plan }
        ),
        detail: run.offer?.replaces
          ? translate(
              'issues.workflows.banner.planChanged',
              'The plan changed since the one you last saw. Matched {{age}}.',
              { age: formatIssueAge(run.createdAt) }
            )
          : translate('issues.workflows.banner.matched', 'Matched {{age}}.', {
              age: formatIssueAge(run.createdAt)
            })
      }
    }
    case 'pending-wait':
      return {
        headline: translate(
          'issues.workflows.banner.pendingWait',
          'Workflow {{name}} is waiting for your approval to continue.',
          { name }
        ),
        detail: null
      }
    case 'held-branch':
      return {
        headline: translate(
          'issues.workflows.banner.heldBranch',
          'Waiting for branch {{branch}} to merge.',
          { branch }
        ),
        detail: translate(
          'issues.workflows.banner.heldBranchDetail',
          'An agent filed this from that branch, so the code it describes may not be in the base branch yet. Workflow {{name}} starts it once the branch merges.',
          { name }
        )
      }
    case 'abandoned':
      return {
        headline: translate(
          'issues.workflows.banner.abandoned',
          'The branch this was filed from was closed without merging.'
        ),
        detail: translate(
          'issues.workflows.banner.abandonedDetail',
          '{{branch}} was closed. The issue may not apply to the base branch.',
          { branch }
        )
      }
    case 'held-chain':
    case 'held-paused':
      return {
        headline: firstHold ? workflowHoldText(firstHold, run) : '',
        detail: translate(
          'issues.workflows.banner.heldDetail',
          'Workflow {{name}} holds this match.',
          {
            name
          }
        )
      }
    case 'queued':
      return {
        headline: translate(
          'issues.workflows.banner.queued',
          'Queued: number {{position}} in line for {{name}}.',
          { position: run.queuePosition ?? 1, name }
        ),
        detail: translate(
          'issues.workflows.banner.queuedDetail',
          'It starts when a slot frees up, if the issue still matches.'
        )
      }
    case 'starting':
      return {
        headline: translate(
          'issues.workflows.banner.starting',
          'Workflow {{name}}, step {{index}} of {{count}}: starting.',
          stepLine(run)
        ),
        detail: null
      }
    case 'active':
      return {
        headline: translate(
          'issues.workflows.banner.active',
          'Workflow {{name}}, step {{index}} of {{count}}: running.',
          stepLine(run)
        ),
        detail: run.resource?.label ?? null
      }
    case 'waiting':
      return {
        headline: translate(
          'issues.workflows.banner.waiting',
          'Workflow {{name}}, step {{index}} of {{count}}: waiting.',
          stepLine(run)
        ),
        detail: null
      }
    case 'needs-attention':
      return {
        headline:
          run.needsAttention === 'launch-uncertain'
            ? translate(
                'issues.workflows.banner.launchUncertain',
                "Quirky can't tell whether this started."
              )
            : translate(
                'issues.workflows.banner.stuckPipeline',
                '{{label}} needs attention: a stage is waiting on you.',
                { label: run.resource?.label ?? name }
              ),
        detail: translate('issues.workflows.banner.attentionDetail', 'Workflow {{name}}.', { name })
      }
    case 'failed':
      return {
        headline: translate('issues.workflows.banner.failed', "Couldn't start: {{reason}}", {
          reason: run.failure?.reason ?? run.stateReason ?? ''
        }),
        detail: translate('issues.workflows.banner.failedDetail', 'Workflow {{name}}, {{age}}.', {
          name,
          age: formatIssueAge(run.updatedAt)
        })
      }
    case 'dropped':
      return {
        headline: translate('issues.workflows.banner.dropped', 'Not started: {{reason}}', {
          reason: run.stateReason ?? ''
        }),
        detail: translate(
          'issues.workflows.banner.droppedDetail',
          'Workflow {{name}} checked again before launching. Workflows fire once per issue; start it by hand if you still want it.',
          { name }
        )
      }
    case 'ended':
      return { headline: '', detail: null }
  }
}

function actionLabel(action: IssueBannerAction): string {
  switch (action) {
    case 'approve':
      return translate('issues.workflows.banner.approve', 'Approve')
    case 'dismiss':
      return translate('issues.workflows.banner.dismiss', 'Dismiss')
    case 'release':
      return translate('issues.workflows.banner.release', 'Release now')
    case 'release-against-base':
      return translate('issues.workflows.banner.releaseAgainstMain', 'Run against main')
    case 'remove':
      return translate('issues.workflows.banner.remove', 'Remove from queue')
    case 'retry':
      return translate('issues.workflows.banner.retry', 'Retry')
    case 'open-run':
      return translate('issues.workflows.banner.openRun', 'Open workflow run')
    case 'edit-workflow':
      return translate('issues.workflows.banner.editWorkflow', 'Edit workflow')
  }
}

function useIssueRuns(targetKey: string, issue: IssueRecord): WorkflowRunSummary[] {
  const host = useWorkflowEditorTarget(targetKey)
  const supported = useAppStore((state) => state.issueWorkflowsTargets[targetKey]?.supported)
  const refreshStamp = useAppStore((state) => state.issueWorkflowsTargets[targetKey]?.runs)
  const [loaded, setLoaded] = useState<{ issueUid: string; runs: WorkflowRunSummary[] } | null>(
    null
  )
  const client = host?.client
  const target = host?.target

  useEffect(() => {
    if (supported !== true || !client || !target) {
      return undefined
    }
    let cancelled = false
    issueWorkflowsRunsList(client, {
      target,
      issue: issue.id,
      states: [...WORKFLOW_RUN_STATES],
      limit: RUNS_PER_ISSUE
    })
      .then((result) => {
        if (!cancelled) {
          setLoaded({ issueUid: issue.uid, runs: result.runs })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoaded({ issueUid: issue.uid, runs: [] })
        }
      })
    return () => {
      cancelled = true
    }
  }, [supported, client, target, issue.id, issue.uid, refreshStamp])

  return loaded?.issueUid === issue.uid ? loaded.runs : []
}

type IssueWorkflowBannerProps = { targetKey: string; issue: IssueRecord }

/** What a workflow is doing with this issue, with the one action that fits; hidden when nothing is. */
export function IssueWorkflowBanner({
  targetKey,
  issue
}: IssueWorkflowBannerProps): React.JSX.Element | null {
  const runs = useIssueRuns(targetKey, issue)
  const workflows = useAppStore((state) => state.issueWorkflowsTargets[targetKey]?.workflows)
  const actions = useWorkflowRunActions(targetKey)
  const openRoute = useOpenAutomationRoute(targetKey)
  const [alsoOpen, setAlsoOpen] = useState(false)
  const { primary, alsoRuns } = selectIssueBannerRuns(runs)
  if (!primary && alsoRuns.length === 0) {
    return null
  }

  const perform = (action: IssueBannerAction, run: WorkflowRunSummary): void => {
    switch (action) {
      case 'approve':
        if (run.offer) {
          void actions.approve(run.offer.id)
        }
        return
      case 'dismiss':
        void actions.dismiss(run.id, run.offer?.id)
        return
      case 'release':
        void actions.release(run.id, 'now')
        return
      case 'release-against-base':
        void actions.release(run.id, 'against-base')
        return
      case 'remove':
        void actions.dismiss(run.id)
        return
      case 'retry':
        void actions.retry(run.id)
        return
      case 'open-run':
        openRoute({ kind: 'run', runId: run.id })
        return
      case 'edit-workflow': {
        const slug = workflows?.find((workflow) => workflow.uid === run.workflowUid)?.slug
        openRoute({ kind: 'editor', workflow: slug ?? null })
      }
    }
  }

  const model = primary ? issueBannerModel(primary) : null
  const copy = primary && model ? bannerCopy(model.kind, primary) : null
  const approval = model?.kind === 'pending' || model?.kind === 'pending-wait'
  const card =
    primary && model && copy ? (
      <div
        data-slot="issue-workflow-banner"
        data-banner-state={model.kind}
        className={cn(
          'flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm',
          TONE_CLASS[model.tone]
        )}
      >
        <BannerIcon tone={model.tone} />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{copy.headline}</p>
          {copy.detail ? <p className="mt-0.5 text-xs opacity-80">{copy.detail}</p> : null}
          {primary.state === 'held' && primary.holds.length > 1 ? (
            <ul className="mt-1 text-xs opacity-80">
              {orderedHolds(primary.holds)
                .slice(1)
                .map((hold) => (
                  <li key={hold.reason}>{workflowHoldText(hold, primary)}</li>
                ))}
            </ul>
          ) : null}
          {actions.error ? (
            <p role="alert" className="mt-1 text-xs text-destructive">
              {actions.error}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {model.actions.map((action, index) => (
            <Button
              key={action}
              type="button"
              size="xs"
              variant={index === 0 && approval ? 'default' : index === 0 ? 'outline' : 'ghost'}
              disabled={actions.pendingId === primary.id || actions.pendingId === primary.offer?.id}
              onClick={() => perform(action, primary)}
            >
              {actionLabel(action)}
            </Button>
          ))}
        </div>
      </div>
    ) : null

  return (
    <div data-slot="issue-workflow-banner-area" className="flex shrink-0 flex-col gap-2 px-4 pt-3">
      {card ? approval ? <SecuritySurface>{card}</SecuritySurface> : card : null}
      {alsoRuns.length > 0 ? (
        <Collapsible
          open={alsoOpen}
          onOpenChange={setAlsoOpen}
          data-slot="issue-workflow-also-runs"
        >
          <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <ChevronRight className={cn('size-3.5', alsoOpen && 'rotate-90')} />
            {translate(
              'issues.workflows.banner.alsoRunning',
              'Also running on this issue: {{count}}',
              { count: alsoRuns.length }
            )}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-1 flex flex-col gap-1 pl-4">
              {alsoRuns.map((run) => (
                <li key={run.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate">{run.workflowName}</span>
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    onClick={() => openRoute({ kind: 'run', runId: run.id })}
                  >
                    {translate('issues.workflows.banner.openRun', 'Open workflow run')}
                  </Button>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  )
}
