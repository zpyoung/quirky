import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { translate } from '@/i18n/i18n'
import { issueWorkflowsRunsGet } from '@/runtime/runtime-issue-workflows-client'
import { useAppStore } from '@/store'
import {
  WORKFLOW_IN_FLIGHT_RUN_STATES,
  type WorkflowRunDetail
} from '../../../../../shared/issues/workflows/workflow-run-types'
import { workflowSelectedStepId, workflowSelectionKeyOfStep } from './workflow-canvas-layout'
import { WorkflowWarningNotice } from './workflow-editor-notice'
import { useWorkflowEditorTarget } from './workflow-editor-target'
import { useWorkflowRunActions, workflowActionErrorText } from './workflow-run-actions'
import { workflowRunNodeStatus } from './workflow-run-node-status'
import { WorkflowCancelRunDialog } from './WorkflowCancelRunDialog'
import { WorkflowCanvas } from './WorkflowCanvas'
import { WorkflowRunStepInspector } from './WorkflowRunStepInspector'
import { WorkflowRunTimeline } from './WorkflowRunTimeline'

type RunViewTab = 'canvas' | 'timeline'

const CLOCK_TICK_MS = 60_000

type WorkflowRunViewProps = {
  targetKey: string
  runId: string
  onClose: () => void
  onOpenWorkflow: (workflow: string) => void
}

/** One workflow run on the canvas of its pinned revision, or as a timeline, with Cancel run and step retry. */
export function WorkflowRunView({
  targetKey,
  runId,
  onClose,
  onOpenWorkflow
}: WorkflowRunViewProps): React.JSX.Element {
  const host = useWorkflowEditorTarget(targetKey)
  const client = host?.client
  const refreshStamp = useAppStore((state) => state.issueWorkflowsTargets[targetKey]?.runs)
  const workflows = useAppStore((state) => state.issueWorkflowsTargets[targetKey]?.workflows)
  const selectIssue = useAppStore((state) => state.selectIssue)
  const setIssuesViewPreferences = useAppStore((state) => state.setIssuesViewPreferences)
  const actions = useWorkflowRunActions(targetKey)
  const [run, setRun] = useState<WorkflowRunDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<RunViewTab>('canvas')
  const [selectedStepId, setSelectedStepId] = useState<string | null | undefined>(undefined)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const load = useCallback(async (): Promise<void> => {
    if (!client) {
      return
    }
    try {
      const result = await issueWorkflowsRunsGet(client, { runId })
      setRun(result.run)
      setError(null)
    } catch (failure) {
      setError(workflowActionErrorText(failure))
    }
  }, [client, runId])

  useEffect(() => {
    void load()
  }, [load, refreshStamp])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_TICK_MS)
    return () => window.clearInterval(timer)
  }, [])

  const nodeStatus = useMemo(() => (run ? workflowRunNodeStatus(run) : undefined), [run])
  const inFlight = run ? WORKFLOW_IN_FLIGHT_RUN_STATES.includes(run.state) : false
  const workflowSlug = run
    ? workflows?.find((workflow) => workflow.uid === run.workflowUid)?.slug
    : undefined
  const selectedId = selectedStepId === undefined ? (run?.cursorStepId ?? null) : selectedStepId
  const selectedStep = run?.steps.find((step) => step.stepId === selectedId)

  const openIssue = (): void => {
    if (!run) {
      return
    }
    setIssuesViewPreferences(targetKey, { mainView: 'issues', viewId: 'all', filters: {} })
    selectIssue(targetKey, run.issueId)
  }

  if (!run) {
    return error ? (
      <p role="alert" className="p-4 text-sm text-destructive">
        {error}
      </p>
    ) : (
      <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {translate('issues.workflows.run.loading', 'Loading the run…')}
      </div>
    )
  }

  return (
    <div data-slot="workflow-run-view" className="flex min-h-0 flex-1 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={translate('issues.workflows.run.back', 'Back to automation')}
          onClick={onClose}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <h2 className="text-sm font-semibold">
          <span className="mr-2 font-mono text-xs text-muted-foreground">{run.issueId}</span>
          {run.workflowName}
        </h2>
        <Badge variant="outline">
          {translate('issues.workflows.run.pinned', 'rev {{rev}}, pinned at start', {
            rev: run.workflowRev
          })}
        </Badge>
        <span className="grow" />
        <Tabs
          value={tab}
          onValueChange={(next) => setTab(next === 'timeline' ? 'timeline' : 'canvas')}
        >
          <TabsList aria-label={translate('issues.workflows.run.view', 'Run view')}>
            <TabsTrigger value="canvas">
              <span className="text-xs">{translate('issues.workflows.run.canvas', 'Canvas')}</span>
            </TabsTrigger>
            <TabsTrigger value="timeline">
              <span className="text-xs">
                {translate('issues.workflows.run.timeline', 'Timeline')}
              </span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <Button type="button" variant="ghost" size="sm" onClick={openIssue}>
          {translate('issues.workflows.run.openIssue', 'Open issue')}
        </Button>
        {workflowSlug ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onOpenWorkflow(workflowSlug)}
          >
            {translate('issues.workflows.run.openWorkflow', 'Open workflow')}
          </Button>
        ) : null}
        {inFlight ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setCancelOpen(true)}>
            {translate('issues.workflows.run.cancel', 'Cancel run')}
          </Button>
        ) : null}
        {run.state === 'failed' ? (
          <Button
            type="button"
            size="sm"
            disabled={actions.pendingId === run.id}
            onClick={() => void actions.retry(run.id)}
          >
            {translate('issues.workflows.run.retry', 'Retry')}
          </Button>
        ) : null}
      </div>

      {run.failure ? (
        <WorkflowWarningNotice slot="workflow-run-failure">
          {translate('issues.workflows.run.failure', 'Failed at {{step}}: {{reason}}', {
            step: run.failure.stepId,
            reason: run.failure.reason
          })}
        </WorkflowWarningNotice>
      ) : null}
      {actions.error || error ? (
        <p role="alert" className="text-xs text-destructive">
          {actions.error ?? error}
        </p>
      ) : null}

      {tab === 'canvas' ? (
        <WorkflowCanvas
          definition={run.definition}
          readOnly
          claimsIssue={run.definition.claimsIssue}
          nodeStatus={nodeStatus}
          selectedNodeId={selectedId === null ? null : workflowSelectionKeyOfStep(selectedId)}
          onSelectNode={(nodeId) => {
            const stepId = workflowSelectedStepId(nodeId)
            setSelectedStepId(run.steps.some((step) => step.stepId === stepId) ? stepId : null)
          }}
          dock={
            selectedStep ? (
              <WorkflowRunStepInspector
                key={selectedStep.stepId}
                run={run}
                step={selectedStep}
                actions={actions}
                now={now}
                onClose={() => setSelectedStepId(null)}
              />
            ) : null
          }
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
          <WorkflowRunTimeline events={run.events} cursorStepId={run.cursorStepId} />
        </div>
      )}

      <WorkflowCancelRunDialog
        targetKey={targetKey}
        run={run}
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        onCanceled={() => void load()}
      />
    </div>
  )
}
