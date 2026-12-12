import React, { useMemo, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { translate } from '@/i18n/i18n'
import {
  WORKFLOW_END_STEP,
  workflowStepOutputs,
  type WorkflowDefinition,
  type WorkflowProblem,
  type WorkflowStep
} from '../../../../../shared/issues/workflows/workflow-types'
import { FlowInspectorShell } from '../../flow-canvas/FlowInspectorShell'
import { WorkflowCriteriaFields } from './workflow-editor-criteria-fields'
import { FieldRow, OptionSelect, type FieldOption } from './workflow-editor-fields'
import { IssueActionFields, NotifyFields } from './workflow-editor-issue-action-fields'
import {
  removeStep,
  renameStep,
  setStepOutput,
  workflowKindLabel,
  workflowOutputFieldLabel
} from './workflow-editor-model'
import { ActionFields, WaitFields } from './workflow-editor-step-fields'

type StepTab = 'settings' | 'outputs'

const NO_OUTPUT = '__none__'

type WorkflowStepInspectorProps = {
  definition: WorkflowDefinition
  stepId: string
  /** Problems the editor found for this step; field messages show under their controls. */
  problems: readonly WorkflowProblem[]
  onChange: (next: WorkflowDefinition) => void
  /** Called with the step's new id after a rename so the editor keeps it selected. */
  onRenamed: (stepId: string) => void
  onClose: () => void
}

function optionalOutputField(step: WorkflowStep): string | null {
  switch (step.type) {
    case 'action':
    case 'issue_action':
      return 'failed'
    case 'wait':
      return 'not_met'
    case 'condition':
    case 'notify':
      return null
  }
}

function requiredOutputFields(step: WorkflowStep): string[] {
  switch (step.type) {
    case 'condition':
      return ['yes', 'no']
    case 'action':
      return ['done']
    case 'wait':
      return ['met']
    case 'issue_action':
    case 'notify':
      return ['next']
  }
}

function OutputsTab({
  definition,
  stepId,
  step,
  errors,
  onChange
}: {
  definition: WorkflowDefinition
  stepId: string
  step: WorkflowStep
  errors: (field: string) => string | undefined
  onChange: (next: WorkflowStep) => void
}): React.JSX.Element {
  const targets = new Map(workflowStepOutputs(step).map((output) => [output.field, output.target]))
  const optional = optionalOutputField(step)
  const fields = [...requiredOutputFields(step), ...(optional ? [optional] : [])]
  const stepOptions: FieldOption<string>[] = [
    { value: WORKFLOW_END_STEP, label: workflowKindLabel('end') },
    ...Object.keys(definition.steps)
      .filter((id) => id !== stepId)
      .map((id) => ({ value: id, label: id }))
  ]
  return (
    <div className="space-y-4">
      {fields.map((field) => {
        const target = targets.get(field)
        const isOptional = field === optional
        const options: FieldOption<string>[] =
          target !== undefined && !stepOptions.some((option) => option.value === target)
            ? [...stepOptions, { value: target, label: target }]
            : stepOptions
        return (
          <FieldRow
            key={field}
            label={workflowOutputFieldLabel(field)}
            hint={
              isOptional
                ? translate(
                    'issues.workflows.step.optionalOutputHint',
                    'Leave unset to end the run when this happens.'
                  )
                : undefined
            }
          >
            <OptionSelect
              value={target ?? NO_OUTPUT}
              options={
                isOptional
                  ? [
                      {
                        value: NO_OUTPUT,
                        label: translate('issues.workflows.step.endsRun', 'Ends the run')
                      },
                      ...options
                    ]
                  : options
              }
              ariaLabel={workflowOutputFieldLabel(field)}
              onChange={(next) =>
                onChange(setStepOutput(step, field, next === NO_OUTPUT ? undefined : next))
              }
            />
            {errors(field) ? (
              <p role="alert" className="text-2xs text-destructive">
                {errors(field)}
              </p>
            ) : null}
          </FieldRow>
        )
      })}
    </div>
  )
}

function SettingsTab({
  step,
  errors,
  onChange
}: {
  step: WorkflowStep
  errors: (field: string) => string | undefined
  onChange: (next: WorkflowStep) => void
}): React.JSX.Element {
  switch (step.type) {
    case 'condition':
      return (
        <FieldRow label={translate('issues.workflows.step.condition', 'When the issue matches')}>
          <WorkflowCriteriaFields
            criteria={step.when}
            onChange={(when) => onChange({ ...step, when })}
          />
        </FieldRow>
      )
    case 'action':
      return <ActionFields step={step} errors={errors} onChange={onChange} />
    case 'wait':
      return <WaitFields step={step} errors={errors} onChange={onChange} />
    case 'issue_action':
      return <IssueActionFields step={step} errors={errors} onChange={onChange} />
    case 'notify':
      return <NotifyFields step={step} errors={errors} onChange={onChange} />
  }
}

/** Settings and outputs of the selected step, with its id editable in the header. */
export function WorkflowStepInspector({
  definition,
  stepId,
  problems,
  onChange,
  onRenamed,
  onClose
}: WorkflowStepInspectorProps): React.JSX.Element | null {
  const [tab, setTab] = useState<StepTab>('settings')
  const [idDraft, setIdDraft] = useState(stepId)
  const step = definition.steps[stepId]

  const messageFor = useMemo(() => {
    const byField = new Map<string, string>()
    for (const problem of problems) {
      if (problem.field !== undefined && !byField.has(problem.field)) {
        byField.set(problem.field, problem.message)
      }
    }
    return (field: string) => byField.get(field)
  }, [problems])

  if (!step) {
    return null
  }
  const outputFields = new Set([...requiredOutputFields(step), optionalOutputField(step) ?? ''])
  const settingsHasError = problems.some((problem) => !outputFields.has(problem.field ?? ''))
  const outputsHasError = problems.some((problem) => outputFields.has(problem.field ?? ''))
  const kind = step.type === 'action' ? step.action : step.type

  const commitId = (): void => {
    const next = idDraft.trim()
    if (next === stepId || next.length === 0) {
      setIdDraft(stepId)
      return
    }
    const renamed = renameStep(definition, stepId, next)
    if (renamed === definition) {
      setIdDraft(stepId)
      return
    }
    onChange(renamed)
    onRenamed(next)
  }

  return (
    <FlowInspectorShell
      ariaLabel={translate('issues.workflows.step.ariaLabel', 'Step settings')}
      slot="workflow-step-inspector"
      title={
        <div className="min-w-0 flex-1">
          <p className="text-2xs text-muted-foreground">{workflowKindLabel(kind)}</p>
          <Input
            value={idDraft}
            aria-label={translate('issues.workflows.step.id', 'Step id')}
            className="h-8 font-mono text-xs"
            onChange={(event) => setIdDraft(event.target.value)}
            onBlur={commitId}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                commitId()
              }
            }}
          />
        </div>
      }
      actions={
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={translate('issues.workflows.step.delete', 'Delete step')}
          onClick={() => {
            onChange(removeStep(definition, stepId))
            onClose()
          }}
        >
          <span className="inline-flex text-destructive">
            <Trash2 className="size-3.5" />
          </span>
        </Button>
      }
      tabs={[
        {
          id: 'settings',
          label: translate('issues.workflows.step.tabSettings', 'Settings'),
          hasError: settingsHasError
        },
        {
          id: 'outputs',
          label: translate('issues.workflows.step.tabOutputs', 'Outputs'),
          hasError: outputsHasError
        }
      ]}
      activeTab={tab}
      onTabChange={(next) => {
        if (next === 'settings' || next === 'outputs') {
          setTab(next)
        }
      }}
      tabsLabel={translate('issues.workflows.step.tabs', 'Step sections')}
      closeLabel={translate('issues.workflows.inspector.close', 'Close')}
      tabErrorLabel={translate('issues.workflows.inspector.tabHasError', 'has an error')}
      onClose={onClose}
    >
      {tab === 'settings' ? (
        <SettingsTab
          step={step}
          errors={messageFor}
          onChange={(next) =>
            onChange({ ...definition, steps: { ...definition.steps, [stepId]: next } })
          }
        />
      ) : (
        <OutputsTab
          definition={definition}
          stepId={stepId}
          step={step}
          errors={messageFor}
          onChange={(next) =>
            onChange({ ...definition, steps: { ...definition.steps, [stepId]: next } })
          }
        />
      )}
    </FlowInspectorShell>
  )
}
