import React, { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import {
  issueWorkflowsGet,
  issueWorkflowsRunsList,
  type IssueWorkflowsRunsListResult
} from '@/runtime/runtime-issue-workflows-client'
import {
  WORKFLOW_IN_FLIGHT_RUN_STATES,
  type WorkflowDetail
} from '../../../../../shared/issues/workflows/workflow-run-types'
import { AutomationActivePane, AutomationRecentPane } from './AutomationRunPanes'
import { useWorkflowEditorTarget } from './workflow-editor-target'
import { useWorkflowRunActions, workflowActionErrorText } from './workflow-run-actions'
import { WorkflowCanvas } from './WorkflowCanvas'

type ArchivedTab = 'runs' | 'revisions'

type WorkflowArchivedViewProps = {
  targetKey: string
  /** Slug of the archived workflow. */
  workflow: string
  onClose: () => void
  onOpenRun: (runId: string) => void
}

/** An archived workflow's runs and revisions, read only: it has no Save, no step editing and no inspector. */
export function WorkflowArchivedView({
  targetKey,
  workflow,
  onClose,
  onOpenRun
}: WorkflowArchivedViewProps): React.JSX.Element {
  const host = useWorkflowEditorTarget(targetKey)
  const client = host?.client
  const target = host?.target
  const issues = host?.issues
  const refreshStamp = useAppStore((state) => state.issueWorkflowsTargets[targetKey]?.runs)
  const actions = useWorkflowRunActions(targetKey)
  const [tab, setTab] = useState<ArchivedTab>('runs')
  const [rev, setRev] = useState<number | null>(null)
  const [detail, setDetail] = useState<WorkflowDetail | null>(null)
  const [runs, setRuns] = useState<IssueWorkflowsRunsListResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!client || !target) {
      return undefined
    }
    let cancelled = false
    issueWorkflowsGet(client, { target, workflow, ...(rev === null ? {} : { rev }) })
      .then((result) => {
        if (!cancelled) {
          setDetail(result.workflow)
          setError(null)
        }
      })
      .catch((failure: unknown) => {
        if (!cancelled) {
          setError(workflowActionErrorText(failure))
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, target, workflow, rev])

  useEffect(() => {
    if (!client || !target) {
      return undefined
    }
    let cancelled = false
    issueWorkflowsRunsList(client, { target, workflow })
      .then((result) => {
        if (!cancelled) {
          setRuns(result)
        }
      })
      .catch((failure: unknown) => {
        if (!cancelled) {
          setError(workflowActionErrorText(failure))
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, target, workflow, refreshStamp])

  const inFlight = useMemo(
    () => (runs?.runs ?? []).filter((run) => WORKFLOW_IN_FLIGHT_RUN_STATES.includes(run.state)),
    [runs]
  )
  const liveRev = detail?.liveRev ?? 0
  const shownRev = rev ?? liveRev
  const revisions = (
    detail?.revisions ??
    Array.from({ length: liveRev }, (_, index) => ({
      rev: index + 1,
      status: 'superseded' as const
    }))
  ).toReversed()
  const titleOf = (issueId: string): string =>
    issues?.find((issue) => issue.id === issueId)?.title ?? ''

  return (
    <div data-slot="workflow-archived-view" className="flex min-h-0 flex-1 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={translate('issues.workflows.archivedView.back', 'Back to workflows')}
          onClick={onClose}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <h2 className="text-sm font-semibold">{detail?.name ?? workflow}</h2>
        <Badge variant="outline">
          {translate('issues.workflows.archivedView.readOnly', 'Archived, read only')}
        </Badge>
        <span className="grow" />
        <Tabs
          value={tab}
          onValueChange={(next) => setTab(next === 'revisions' ? 'revisions' : 'runs')}
        >
          <TabsList
            aria-label={translate('issues.workflows.archivedView.sections', 'Archived sections')}
          >
            <TabsTrigger value="runs">
              <span className="text-xs">
                {translate('issues.workflows.archivedView.tabRuns', 'Runs')}
              </span>
            </TabsTrigger>
            <TabsTrigger value="revisions">
              <span className="text-xs">
                {translate('issues.workflows.archivedView.tabRevisions', 'Revisions')}
              </span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {tab === 'runs' ? (
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
          {runs ? (
            <>
              <AutomationActivePane runs={inFlight} actions={actions} onOpenRun={onOpenRun} />
              <AutomationRecentPane events={runs.recent} titleOf={titleOf} onOpenRun={onOpenRun} />
            </>
          ) : (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {translate('issues.workflows.archivedView.loading', 'Loading the workflow…')}
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          {revisions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {translate(
                'issues.workflows.archivedView.noRevisions',
                'This workflow has no saved revisions.'
              )}
            </p>
          ) : (
            <div
              role="group"
              aria-label={translate('issues.workflows.archivedView.revisions', 'Revisions')}
              className="flex flex-wrap items-center gap-1.5"
            >
              {revisions.map(({ rev: number, status }) => (
                <Button
                  key={number}
                  type="button"
                  size="xs"
                  variant={number === shownRev ? 'secondary' : 'outline'}
                  aria-pressed={number === shownRev}
                  onClick={() => setRev(number)}
                >
                  {status === 'rejected'
                    ? translate(
                        'issues.workflows.archivedView.revRejected',
                        'Rev {{rev}} (rejected)',
                        { rev: number }
                      )
                    : translate('issues.workflows.archivedView.rev', 'Rev {{rev}}', {
                        rev: number
                      })}
                </Button>
              ))}
            </div>
          )}
          {detail ? (
            <WorkflowCanvas
              key={shownRev}
              definition={detail.definition}
              readOnly
              claimsIssue={detail.definition.claimsIssue}
              showBranchGuard={host ? !host.isFolderProject : false}
            />
          ) : null}
        </div>
      )}
    </div>
  )
}
