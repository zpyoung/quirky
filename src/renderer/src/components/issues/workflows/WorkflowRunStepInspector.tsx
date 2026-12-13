import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { openBot } from '../../bots/open-bot'
import { FlowInspectorShell } from '../../flow-canvas/FlowInspectorShell'
import type {
  StepResource,
  WorkflowRunDetail,
  WorkflowStepState,
  WorkflowStepView
} from '../../../../../shared/issues/workflows/workflow-run-types'
import { formatIssueAge } from '../issue-display'
import {
  workflowKindLabel,
  workflowStepKindLine,
  workflowStepSummary
} from './workflow-editor-model'
import type { WorkflowRunActions } from './workflow-run-actions'
import { workflowStepOutputLabel } from './workflow-run-text'
import { formatWorkflowSpan, formatWorkflowTimeLeft } from './workflow-time'

type InspectorTab = 'details' | 'attempts'

function stepStateLabel(state: WorkflowStepState): string {
  switch (state) {
    case 'approval':
      return translate('issues.workflows.runStep.stateApproval', 'Waiting for approval')
    case 'queued':
      return translate('issues.workflows.runStep.stateQueued', 'Queued')
    case 'launching':
      return translate('issues.workflows.runStep.stateLaunching', 'Starting')
    case 'reconciling':
      return translate('issues.workflows.runStep.stateReconciling', 'Checking whether it started')
    case 'active':
      return translate('issues.workflows.runStep.stateActive', 'Running')
    case 'waiting':
      return translate('issues.workflows.runStep.stateWaiting', 'Waiting')
    case 'done':
      return translate('issues.workflows.runStep.stateDone', 'Done')
    case 'failed':
      return translate('issues.workflows.runStep.stateFailed', 'Failed')
  }
}

function Field({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="space-y-0.5">
      <div className="text-2xs font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="text-sm">{children}</div>
    </div>
  )
}

function ResourceLink({ resource }: { resource: StepResource }): React.JSX.Element {
  const openWorkstreamDashboard = useAppStore((state) => state.openWorkstreamDashboard)
  const open = (): void => {
    if (resource.kind === 'bot-item') {
      openBot(resource.botId)
    } else {
      openWorkstreamDashboard(resource.workstreamId)
    }
  }
  return (
    <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={open}>
      {resource.label}
    </Button>
  )
}

function ContinueWithoutWaiting({
  busy,
  onConfirm
}: {
  busy: boolean
  onConfirm: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        {translate('issues.workflows.runStep.continue', 'Continue without waiting…')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="compact">
          <DialogHeader>
            <DialogTitle size="compact">
              {translate('issues.workflows.runStep.continueTitle', 'Continue without waiting?')}
            </DialogTitle>
            <DialogDescription size="compact">
              {translate(
                'issues.workflows.runStep.continueBody',
                'The run moves on as if the wait was met. It is recorded as your manual override, not as the event.'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              {translate('issues.workflows.runStep.keepWaiting', 'Keep waiting')}
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => {
                setOpen(false)
                onConfirm()
              }}
            >
              {translate('issues.workflows.runStep.continueConfirm', 'Continue')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

type WorkflowRunStepInspectorProps = {
  run: WorkflowRunDetail
  step: WorkflowStepView
  actions: WorkflowRunActions
  now: number
  onClose: () => void
}

/** One step of a run: what it did and produced, its wait with Continue without waiting, and its attempts with Retry. */
export function WorkflowRunStepInspector({
  run,
  step,
  actions,
  now,
  onClose
}: WorkflowRunStepInspectorProps): React.JSX.Element {
  const [tab, setTab] = useState<InspectorTab>('details')
  const definitionStep = run.definition.steps[step.stepId]
  const waiting = step.kind === 'wait' && step.state === 'waiting'
  const failed = step.state === 'failed'
  const timeLeft = step.waitUntil !== null ? formatWorkflowTimeLeft(step.waitUntil, now) : null

  return (
    <FlowInspectorShell
      ariaLabel={translate('issues.workflows.runStep.ariaLabel', 'Step details')}
      slot="workflow-run-step-inspector"
      title={
        <div className="min-w-0">
          <div className="text-xs text-muted-foreground">
            {definitionStep ? workflowStepKindLine(definitionStep) : workflowKindLabel(step.kind)}
          </div>
          <div className="truncate text-sm font-semibold">
            {definitionStep ? workflowStepSummary(definitionStep) : step.stepId}
          </div>
        </div>
      }
      tabs={[
        { id: 'details', label: translate('issues.workflows.runStep.tabDetails', 'Details') },
        {
          id: 'attempts',
          label: translate('issues.workflows.runStep.tabAttempts', 'Attempts'),
          hasError: failed
        }
      ]}
      activeTab={tab}
      onTabChange={(next) => setTab(next === 'attempts' ? 'attempts' : 'details')}
      tabsLabel={translate('issues.workflows.runStep.tabs', 'Step sections')}
      closeLabel={translate('issues.workflows.inspector.close', 'Close')}
      tabErrorLabel={translate('issues.workflows.inspector.tabHasError', 'has an error')}
      onClose={onClose}
    >
      {tab === 'details' ? (
        <div className="flex flex-col gap-3">
          <Field label={translate('issues.workflows.runStep.state', 'State')}>
            {stepStateLabel(step.state)}
          </Field>
          {step.output ? (
            <Field label={translate('issues.workflows.runStep.output', 'Output')}>
              {workflowStepOutputLabel(step.output)}
              {step.outputReason ? (
                <span className="block text-xs text-muted-foreground">{step.outputReason}</span>
              ) : null}
            </Field>
          ) : null}
          {step.needsAttention ? (
            <Field label={translate('issues.workflows.runStep.attention', 'Needs attention')}>
              {step.needsAttention === 'stuck-pipeline'
                ? translate(
                    'issues.workflows.runStep.stuckPipeline',
                    'A stage is waiting on you. The slot stays held until it ends.'
                  )
                : translate(
                    'issues.workflows.runStep.launchUncertain',
                    "Quirky can't tell whether this started. The slot stays held until it is sorted out."
                  )}
            </Field>
          ) : null}
          {step.plan ? (
            <Field label={translate('issues.workflows.runStep.plan', 'Plan')}>
              {step.plan.summary}
            </Field>
          ) : null}
          {step.resource ? (
            <Field label={translate('issues.workflows.runStep.resource', 'Started')}>
              <ResourceLink resource={step.resource} />
            </Field>
          ) : null}
          {step.result?.prUrl ? (
            <Field label={translate('issues.workflows.runStep.pr', 'Pull request')}>
              <span className="break-all">{step.result.prUrl}</span>
            </Field>
          ) : null}
          {step.result?.filedIssueId ? (
            <Field label={translate('issues.workflows.runStep.filed', 'Filed issue')}>
              {step.result.filedIssueId}
            </Field>
          ) : null}
          {step.result?.error ? (
            <Field label={translate('issues.workflows.runStep.error', 'Error')}>
              <span className="text-destructive">{step.result.error}</span>
            </Field>
          ) : null}
          {step.waitUntil !== null ? (
            <Field label={translate('issues.workflows.runStep.timesOut', 'Times out')}>
              {new Intl.DateTimeFormat(undefined, {
                dateStyle: 'medium',
                timeStyle: 'short'
              }).format(step.waitUntil)}
              {timeLeft ? (
                <span className="block text-xs text-muted-foreground">{timeLeft}</span>
              ) : null}
            </Field>
          ) : null}
          {waiting ? (
            <div className="flex flex-col items-start gap-1">
              <ContinueWithoutWaiting
                busy={actions.pendingId === run.id}
                onConfirm={() => void actions.continueWait(run.id, step.stepId)}
              />
              <span className="text-xs text-muted-foreground">
                {translate(
                  'issues.workflows.runStep.overrideNote',
                  'Recorded as a manual override by you, not as the event.'
                )}
              </span>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {step.attempts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {translate('issues.workflows.runStep.noAttempts', 'This step has not started.')}
            </p>
          ) : (
            <ol className="flex flex-col gap-2">
              {step.attempts.map((attempt) => (
                <li
                  key={attempt.attempt}
                  data-slot="workflow-run-attempt"
                  className="rounded-lg border border-border px-3 py-2 text-xs"
                >
                  <div className="font-medium">
                    {translate('issues.workflows.runStep.attempt', 'Attempt {{number}}', {
                      number: attempt.attempt
                    })}
                    {attempt.outcome ? ` · ${attempt.outcome}` : ''}
                  </div>
                  <div className="text-muted-foreground">
                    {translate('issues.workflows.runStep.attemptStarted', 'Started {{age}}', {
                      age: formatIssueAge(attempt.startedAt)
                    })}
                    {attempt.endedAt !== null
                      ? ` · ${formatWorkflowSpan(attempt.endedAt - attempt.startedAt)}`
                      : ''}
                  </div>
                  {attempt.reason ? <div className="mt-1">{attempt.reason}</div> : null}
                </li>
              ))}
            </ol>
          )}
          {failed ? (
            <div>
              <Button
                type="button"
                size="sm"
                disabled={actions.pendingId === run.id}
                onClick={() => void actions.retry(run.id, step.stepId)}
              >
                {translate('issues.workflows.runStep.retry', 'Retry from this step')}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </FlowInspectorShell>
  )
}
