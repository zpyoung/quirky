import React from 'react'
import { Input } from '@/components/ui/input'
import { translate } from '@/i18n/i18n'
import {
  WORKFLOW_START_WORK_ACTIONS,
  WORKFLOW_WAIT_KINDS,
  type Approval,
  type StartWorkAction,
  type WorkflowStep,
  type WorkflowWaitKind
} from '../../../../../shared/issues/workflows/workflow-types'
import { workflowKindLabel } from './workflow-editor-model'
import {
  ChoiceToggle,
  FieldRow,
  OptionSelect,
  WorkflowNumberInput,
  type FieldOption
} from './workflow-editor-fields'

type ActionStep = Extract<WorkflowStep, { type: 'action' }>
type WaitStep = Extract<WorkflowStep, { type: 'wait' }>

export const UNSET = '__unset__'
const DEFAULT_WAIT_DAYS = 7

/** The message for one field of the step, shown under the control. */
export type FieldErrors = (field: string) => string | undefined

export function FieldError({ message }: { message: string | undefined }): React.JSX.Element | null {
  return message ? (
    <p role="alert" className="text-2xs text-destructive">
      {message}
    </p>
  ) : null
}

export function TextField({
  label,
  value,
  placeholder,
  error,
  onChange
}: {
  label: string
  value: string
  placeholder?: string
  error: string | undefined
  onChange: (next: string | undefined) => void
}): React.JSX.Element {
  return (
    <FieldRow label={label}>
      <Input
        value={value}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        placeholder={placeholder}
        className="h-8 text-xs"
        onChange={(event) =>
          onChange(event.target.value.length > 0 ? event.target.value : undefined)
        }
      />
      <FieldError message={error} />
    </FieldRow>
  )
}

function actionTemplate(kind: StartWorkAction, from: ActionStep): ActionStep {
  const common = {
    type: 'action' as const,
    done: from.done,
    ...(from.failed ? { failed: from.failed } : {})
  }
  switch (kind) {
    case 'worktree_run':
    case 'new_workstream':
      return { ...common, action: kind }
    case 'feed_workstream':
      return { ...common, action: kind, workstream: '' }
    case 'hand_to_bot':
      return { ...common, action: kind, bot: '' }
  }
}

function approvalOptions(): FieldOption<Approval | typeof UNSET>[] {
  return [
    {
      value: UNSET,
      label: translate('issues.workflows.step.approvalDefault', 'Use workflow default')
    },
    {
      value: 'auto',
      label: translate('issues.workflows.trigger.approvalAuto', 'Start automatically')
    },
    { value: 'ask', label: translate('issues.workflows.trigger.approvalAsk', 'Ask first') }
  ]
}

function withApproval(step: ActionStep, value: Approval | typeof UNSET): ActionStep {
  if (step.action === 'feed_workstream') {
    return step
  }
  const next = { ...step }
  if (value === UNSET) {
    delete next.approval
  } else {
    next.approval = value
  }
  return next
}

function withOptional<TKey extends 'pipeline' | 'repo' | 'base' | 'orchestrator'>(
  step: Extract<ActionStep, { action: 'worktree_run' | 'new_workstream' }>,
  key: TKey,
  value: string | undefined
): ActionStep {
  const next = { ...step }
  if (value === undefined) {
    delete next[key]
  } else {
    next[key] = value
  }
  return next
}

/** Fields of a start-work step: which action, and what it needs. */
export function ActionFields({
  step,
  errors,
  onChange
}: {
  step: ActionStep
  errors: FieldErrors
  onChange: (next: ActionStep) => void
}): React.JSX.Element {
  const kindOptions = WORKFLOW_START_WORK_ACTIONS.map((value) => ({
    value,
    label: workflowKindLabel(value)
  }))
  return (
    <div className="space-y-4">
      <FieldRow label={translate('issues.workflows.step.actionType', 'Action')}>
        <ChoiceToggle
          value={step.action}
          options={kindOptions}
          ariaLabel={translate('issues.workflows.step.actionType', 'Action')}
          onChange={(kind) => onChange(actionTemplate(kind, step))}
        />
      </FieldRow>
      {step.action === 'worktree_run' || step.action === 'new_workstream' ? (
        <>
          <TextField
            label={translate('issues.workflows.step.pipeline', 'Pipeline')}
            value={step.pipeline ?? ''}
            placeholder={translate(
              'issues.workflows.step.pipelinePlaceholder',
              "Default for the issue's kind"
            )}
            error={errors('pipeline')}
            onChange={(value) => onChange(withOptional(step, 'pipeline', value))}
          />
          <TextField
            label={translate('issues.workflows.step.repo', 'Repo')}
            value={step.repo ?? ''}
            placeholder={translate(
              'issues.workflows.step.repoPlaceholder',
              "The project's only repo"
            )}
            error={errors('repo')}
            onChange={(value) => onChange(withOptional(step, 'repo', value))}
          />
          <TextField
            label={translate('issues.workflows.step.base', 'Base')}
            value={step.base ?? ''}
            placeholder={translate(
              'issues.workflows.step.basePlaceholder',
              "The repo's default branch"
            )}
            error={errors('base')}
            onChange={(value) => onChange(withOptional(step, 'base', value))}
          />
          <TextField
            label={translate('issues.workflows.step.orchestrator', 'Orchestrator')}
            value={step.orchestrator ?? ''}
            placeholder={translate(
              'issues.workflows.step.orchestratorPlaceholder',
              'Project default'
            )}
            error={errors('orchestrator')}
            onChange={(value) => onChange(withOptional(step, 'orchestrator', value))}
          />
        </>
      ) : null}
      {step.action === 'feed_workstream' ? (
        <TextField
          label={translate('issues.workflows.step.workstream', 'Workstream')}
          value={step.workstream}
          error={errors('workstream')}
          onChange={(value) => onChange({ ...step, workstream: value ?? '' })}
        />
      ) : null}
      {step.action === 'hand_to_bot' ? (
        <TextField
          label={translate('issues.workflows.step.bot', 'Bot')}
          value={step.bot}
          error={errors('bot')}
          onChange={(value) => onChange({ ...step, bot: value ?? '' })}
        />
      ) : null}
      {step.action === 'feed_workstream' ? (
        <p className="text-2xs text-muted-foreground">
          {translate(
            'issues.workflows.step.feedAlwaysAsks',
            'Feeding a workstream always asks first, whatever the workflow default says.'
          )}
        </p>
      ) : (
        <FieldRow label={translate('issues.workflows.step.approval', 'Approval')}>
          <OptionSelect
            value={step.approval ?? UNSET}
            options={approvalOptions()}
            ariaLabel={translate('issues.workflows.step.approval', 'Approval')}
            onChange={(value) => onChange(withApproval(step, value))}
          />
        </FieldRow>
      )}
    </div>
  )
}

function waitKindOptions(): FieldOption<WorkflowWaitKind>[] {
  const labels: Record<WorkflowWaitKind, string> = {
    pr_merged: translate('issues.workflows.summary.waitPrMerged', 'PR merges'),
    branch_merged: translate('issues.workflows.summary.waitBranchMerged', 'Branch merges'),
    approval: translate('issues.workflows.summary.waitApproval', 'Approval'),
    days: translate('issues.workflows.step.waitDaysOption', 'Days pass')
  }
  return WORKFLOW_WAIT_KINDS.map((value) => ({ value, label: labels[value] }))
}

function withWaitKind(step: WaitStep, kind: WorkflowWaitKind): WaitStep {
  const next = { ...step, for: kind }
  if (kind === 'days') {
    next.days = step.days ?? DEFAULT_WAIT_DAYS
  } else {
    delete next.days
  }
  return next
}

/** Fields of a wait step: what it waits for and when it gives up. */
export function WaitFields({
  step,
  errors,
  onChange
}: {
  step: WaitStep
  errors: FieldErrors
  onChange: (next: WaitStep) => void
}): React.JSX.Element {
  return (
    <div className="space-y-4">
      <FieldRow label={translate('issues.workflows.step.waitFor', 'Wait for')}>
        <ChoiceToggle
          value={step.for}
          options={waitKindOptions()}
          ariaLabel={translate('issues.workflows.step.waitFor', 'Wait for')}
          onChange={(kind) => onChange(withWaitKind(step, kind))}
        />
      </FieldRow>
      {step.for === 'days' ? (
        <FieldRow label={translate('issues.workflows.step.waitDays', 'Days to wait')}>
          <WorkflowNumberInput
            value={step.days ?? DEFAULT_WAIT_DAYS}
            min={1}
            max={365}
            ariaLabel={translate('issues.workflows.step.waitDays', 'Days to wait')}
            onCommit={(days) => onChange({ ...step, days })}
          />
          <FieldError message={errors('wait.days') ?? errors('wait')} />
        </FieldRow>
      ) : null}
      <FieldRow
        label={translate('issues.workflows.step.timeout', 'Give up after')}
        hint={translate(
          'issues.workflows.step.timeoutHint',
          'A whole number of days or hours, like 7d or 12h. A timeout takes the Not met output.'
        )}
      >
        <Input
          value={step.timeout}
          aria-label={translate('issues.workflows.step.timeout', 'Give up after')}
          aria-invalid={errors('wait.timeout') ? true : undefined}
          className="h-8 w-28 text-xs"
          onChange={(event) => onChange({ ...step, timeout: event.target.value })}
        />
        <FieldError message={errors('wait.timeout')} />
      </FieldRow>
    </div>
  )
}
