import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import {
  issueWorkflowsConflictReason,
  issueWorkflowsMatches,
  issueWorkflowsPreview,
  issueWorkflowsRunsStart,
  type IssueWorkflowsPreviewResult
} from '@/runtime/runtime-issue-workflows-client'
import { useAppStore } from '@/store'
import { WorkflowApprovalScope } from './WorkflowApprovalScope'
import { useWorkflowEditorTarget } from './workflow-editor-target'
import { workflowActionErrorText } from './workflow-run-actions'
import {
  approvedPlanSummaries,
  defaultTickedIssues,
  summarizeRunOnThese
} from './workflow-run-on-these-model'

export type WorkflowRunSource = { kind: 'matches' } | { kind: 'issue'; issueId: string }

type WorkflowStartRunsDialogProps = {
  targetKey: string
  /** Slug of the workflow to run; null keeps the dialog closed. */
  workflow: string | null
  workflowName: string
  source: WorkflowRunSource
  onClose: () => void
}

type Loaded = { preview: IssueWorkflowsPreviewResult; ticked: Set<string>; stale: boolean }

function CapSummaryLine({
  loaded,
  ticked
}: {
  loaded: Loaded
  ticked: IssueWorkflowsPreviewResult['items']
}): React.JSX.Element {
  const { capSummary } = loaded.preview
  const summary = summarizeRunOnThese(ticked, capSummary)
  return (
    <div
      data-slot="workflow-cap-summary"
      className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs"
    >
      <p>
        {translate('issues.workflows.capSummary.selected', '{{selected}} selected.', {
          selected: summary.selected
        })}{' '}
        <span className="font-medium">
          {translate(
            'issues.workflows.capSummary.split',
            '{{startNow}} start now, {{waiting}} wait in line',
            { startNow: summary.startNow, waiting: summary.waiting }
          )}
        </span>
        {summary.heldForBranch > 0
          ? `. ${translate('issues.workflows.capSummary.held', '{{count}} held until their branch merges', { count: summary.heldForBranch })}`
          : ''}
      </p>
      <p className="mt-0.5 text-muted-foreground">
        {translate(
          'issues.workflows.capSummary.slots',
          "The workflow's slots: {{workflowActive}} of {{workflowMax}} in use. This host: {{hostActive}} of {{hostMax}} in use.",
          capSummary
        )}
      </p>
    </div>
  )
}

/**
 * Previews and starts manual runs, for today's matches or for one issue. Starting sends back the
 * revision, step and plan hash that were previewed, so only what was shown gets approved.
 */
export function WorkflowStartRunsDialog({
  targetKey,
  workflow,
  workflowName,
  source,
  onClose
}: WorkflowStartRunsDialogProps): React.JSX.Element {
  const host = useWorkflowEditorTarget(targetKey)
  const refresh = useAppStore((state) => state.refreshIssueWorkflowsTarget)
  const client = host?.client
  const target = host?.target
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [loading, setLoading] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const single = source.kind === 'issue'
  const issueId = source.kind === 'issue' ? source.issueId : null

  const load = useCallback(
    async (stale: boolean): Promise<void> => {
      if (!client || !target || workflow === null) {
        return
      }
      setLoading(true)
      setError(null)
      try {
        const ids = issueId
          ? [issueId]
          : (await issueWorkflowsMatches(client, { target, workflow })).issues
        const preview = await issueWorkflowsPreview(client, { target, workflow, issues: ids })
        const ticked = issueId
          ? new Set(preview.items.filter((item) => item.startable).map((item) => item.issueId))
          : defaultTickedIssues(preview.items)
        setLoaded({ preview, ticked, stale })
      } catch (failure) {
        setError(workflowActionErrorText(failure))
      } finally {
        setLoading(false)
      }
    },
    [client, target, workflow, issueId]
  )

  useEffect(() => {
    setLoaded(null)
    if (workflow !== null) {
      void load(false)
    }
  }, [workflow, load])

  const tickedItems = useMemo(
    () => loaded?.preview.items.filter((item) => loaded.ticked.has(item.issueId)) ?? [],
    [loaded]
  )

  const start = async (): Promise<void> => {
    if (!client || !target || !loaded || workflow === null || tickedItems.length === 0) {
      return
    }
    setStarting(true)
    setError(null)
    try {
      await issueWorkflowsRunsStart(client, {
        target,
        workflow,
        workflowRev: loaded.preview.workflowRev,
        items: tickedItems.map((item) => ({
          issue: item.issueId,
          stepId: item.stepId,
          planHash: item.plan?.hash ?? null
        }))
      })
      void refresh(targetKey)
      onClose()
    } catch (failure) {
      if (issueWorkflowsConflictReason(failure) === 'preview_stale') {
        await load(true)
      } else {
        setError(workflowActionErrorText(failure))
      }
    } finally {
      setStarting(false)
    }
  }

  const toggle = (id: string, on: boolean): void =>
    setLoaded((current) => {
      if (!current) {
        return current
      }
      const ticked = new Set(current.ticked)
      if (on) {
        ticked.add(id)
      } else {
        ticked.delete(id)
      }
      return { ...current, ticked }
    })

  const count = tickedItems.length
  const items = loaded?.preview.items ?? []
  return (
    <Dialog open={workflow !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent surface="security" className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {single
              ? translate('issues.workflows.startRuns.titleOne', 'Run {{name}} on {{issue}}', {
                  name: workflowName,
                  issue: issueId ?? ''
                })
              : translate(
                  'issues.workflows.startRuns.titleMany',
                  'Run {{name}} on existing matches',
                  { name: workflowName }
                )}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'issues.workflows.startRuns.description',
              'Starting a run approves the plan shown below, exactly as previewed.'
            )}
          </DialogDescription>
        </DialogHeader>

        {loaded?.stale ? (
          <p
            role="status"
            data-slot="workflow-preview-stale"
            className="text-xs text-status-warning-foreground"
          >
            {translate(
              'issues.workflows.startRuns.stale',
              'This changed since you opened it. Review the new plan before starting.'
            )}
          </p>
        ) : null}
        {loading && !loaded ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {translate('issues.workflows.startRuns.loading', 'Checking what would start…')}
          </div>
        ) : null}
        {loaded && items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {translate('issues.workflows.startRuns.empty', 'No issues match right now.')}
          </p>
        ) : null}
        {loaded && items.length > 0 ? (
          <>
            <ul
              data-slot="workflow-run-checklist"
              className="flex max-h-64 flex-col overflow-y-auto scrollbar-sleek"
            >
              {items.map((item) => (
                <li key={item.issueId} className="flex items-start gap-2 py-1.5 text-[13px]">
                  <Checkbox
                    checked={loaded.ticked.has(item.issueId)}
                    disabled={!item.startable}
                    aria-label={translate('issues.workflows.startRuns.tick', 'Start {{issue}}', {
                      issue: item.issueId
                    })}
                    onCheckedChange={(next) => toggle(item.issueId, next === true)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate">
                      <span className="mr-2 font-mono text-xs text-muted-foreground">
                        {item.issueId}
                      </span>
                      {item.title}
                    </div>
                    {item.blockedBy ? (
                      <div className="text-xs text-muted-foreground">{item.blockedBy}</div>
                    ) : null}
                    {item.heldBy === 'branch' ? (
                      <div className="text-xs text-muted-foreground">
                        {translate(
                          'issues.workflows.startRuns.heldBranch',
                          'Filed from unmerged branch {{branch}}, so it will be held.',
                          { branch: item.branch ?? '' }
                        )}
                      </div>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
            <WorkflowApprovalScope
              summaries={approvedPlanSummaries(tickedItems)}
              perIssue={!single}
            />
            <CapSummaryLine loaded={loaded} ticked={tickedItems} />
          </>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {translate('issues.workflows.startRuns.back', 'Back')}
          </Button>
          <Button
            type="button"
            disabled={count === 0 || starting || loading}
            onClick={() => void start()}
          >
            {single
              ? translate('issues.workflows.startRuns.startOne', 'Start run')
              : translate('issues.workflows.startRuns.startMany', 'Start {{count}} runs', {
                  count
                })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
