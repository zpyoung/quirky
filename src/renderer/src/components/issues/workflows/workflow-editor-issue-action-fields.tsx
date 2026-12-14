import React from 'react'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { translate } from '@/i18n/i18n'
import {
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  ISSUE_RELATION_KINDS,
  ISSUE_STATUSES,
  type IssueRelationKind
} from '../../../../../shared/issues/issue-types'
import {
  WORKFLOW_NOTIFY_TARGETS,
  type IssueActionSet,
  type WorkflowNotifyTarget,
  type WorkflowStep
} from '../../../../../shared/issues/workflows/workflow-types'
import { issueKindLabel, issuePriorityLabel, issueStatusLabel } from '../issue-display'
import { CommaListInput, FieldRow, OptionSelect, type FieldOption } from './workflow-editor-fields'
import { FieldError, TextField, UNSET, type FieldErrors } from './workflow-editor-step-fields'

const FILED_ISSUE_TITLE = '{{issue.title}}'

type IssueActionStep = Extract<WorkflowStep, { type: 'issue_action' }>
type NotifyStep = Extract<WorkflowStep, { type: 'notify' }>

function statusOptions(): FieldOption<string>[] {
  return [
    { value: UNSET, label: translate('issues.workflows.step.noChange', 'No change') },
    ...ISSUE_STATUSES.map((value) => ({ value, label: issueStatusLabel(value) }))
  ]
}

function priorityOptions(): FieldOption<string>[] {
  return [
    { value: UNSET, label: translate('issues.workflows.step.noChange', 'No change') },
    ...ISSUE_PRIORITIES.map((value) => ({ value, label: issuePriorityLabel(value) }))
  ]
}

function kindOptions(withNoChange: boolean): FieldOption<string>[] {
  const kinds = ISSUE_KINDS.map((value) => ({ value, label: issueKindLabel(value) }))
  return withNoChange
    ? [{ value: UNSET, label: translate('issues.workflows.step.noChange', 'No change') }, ...kinds]
    : kinds
}

function relationLabel(relation: IssueRelationKind): string {
  switch (relation) {
    case 'duplicate_of':
      return translate('issues.workflows.step.relationDuplicateOf', 'Duplicate of')
    case 'related':
      return translate('issues.workflows.step.relationRelated', 'Related to')
    case 'blocks':
      return translate('issues.workflows.step.relationBlocks', 'Blocks')
  }
}

function cleanSet(set: IssueActionSet): IssueActionSet | undefined {
  return Object.values(set).some((value) => value !== undefined) ? set : undefined
}

function withSet(step: IssueActionStep, set: IssueActionSet): IssueActionStep {
  const next = { ...step }
  const cleaned = cleanSet(set)
  if (cleaned) {
    next.set = cleaned
  } else {
    delete next.set
  }
  return next
}

function tokensHint(): string {
  return translate('issues.workflows.step.tokensHint', 'Placeholders you can use: {{tokens}}', {
    tokens:
      '{{issue.id}} {{issue.title}} {{issue.kind}} {{issue.priority}} {{run.pr}} {{step.error}} {{workflow.name}}'
  })
}

/** Fields of an issue action: a comment, field changes, a filed issue and a relation to it. */
export function IssueActionFields({
  step,
  errors,
  onChange
}: {
  step: IssueActionStep
  errors: FieldErrors
  onChange: (next: IssueActionStep) => void
}): React.JSX.Element {
  const set = step.set ?? {}
  return (
    <div className="space-y-4">
      <FieldRow label={translate('issues.workflows.step.comment', 'Comment')} hint={tokensHint()}>
        <Textarea
          value={step.comment ?? ''}
          rows={3}
          aria-label={translate('issues.workflows.step.comment', 'Comment')}
          aria-invalid={errors('issue_action.comment') ? true : undefined}
          onChange={(event) => {
            const next = { ...step }
            if (event.target.value.length > 0) {
              next.comment = event.target.value
            } else {
              delete next.comment
            }
            onChange(next)
          }}
        />
        <FieldError message={errors('issue_action.comment') ?? errors('issue_action')} />
      </FieldRow>

      <div className="space-y-3 rounded-lg border border-border p-3">
        <p className="text-xs font-medium">
          {translate('issues.workflows.step.setFields', 'Change the issue')}
        </p>
        <FieldRow label={translate('issues.workflows.step.setStatus', 'Status')}>
          <OptionSelect
            value={set.status ?? UNSET}
            options={statusOptions()}
            ariaLabel={translate('issues.workflows.step.setStatus', 'Status')}
            onChange={(value) => {
              const status = ISSUE_STATUSES.find((candidate) => candidate === value)
              onChange(withSet(step, { ...set, status }))
            }}
          />
        </FieldRow>
        <FieldRow label={translate('issues.workflows.step.setPriority', 'Priority')}>
          <OptionSelect
            value={set.priority ?? UNSET}
            options={priorityOptions()}
            ariaLabel={translate('issues.workflows.step.setPriority', 'Priority')}
            onChange={(value) => {
              const priority = ISSUE_PRIORITIES.find((candidate) => candidate === value)
              onChange(withSet(step, { ...set, priority }))
            }}
          />
        </FieldRow>
        <FieldRow label={translate('issues.workflows.step.setKind', 'Kind')}>
          <OptionSelect
            value={set.kind ?? UNSET}
            options={kindOptions(true)}
            ariaLabel={translate('issues.workflows.step.setKind', 'Kind')}
            onChange={(value) => {
              const kind = ISSUE_KINDS.find((candidate) => candidate === value)
              onChange(withSet(step, { ...set, kind }))
            }}
          />
        </FieldRow>
        <FieldRow label={translate('issues.workflows.step.addLabels', 'Add labels')}>
          <CommaListInput
            value={set.addLabels ?? []}
            ariaLabel={translate('issues.workflows.step.addLabels', 'Add labels')}
            onCommit={(names) =>
              onChange(withSet(step, { ...set, addLabels: names.length > 0 ? names : undefined }))
            }
          />
        </FieldRow>
        <FieldRow label={translate('issues.workflows.step.removeLabels', 'Remove labels')}>
          <CommaListInput
            value={set.removeLabels ?? []}
            ariaLabel={translate('issues.workflows.step.removeLabels', 'Remove labels')}
            onCommit={(names) =>
              onChange(
                withSet(step, { ...set, removeLabels: names.length > 0 ? names : undefined })
              )
            }
          />
        </FieldRow>
      </div>

      <FileIssueFields step={step} errors={errors} onChange={onChange} />
    </div>
  )
}

function FileIssueFields({
  step,
  errors,
  onChange
}: {
  step: IssueActionStep
  errors: FieldErrors
  onChange: (next: IssueActionStep) => void
}): React.JSX.Element {
  const { file } = step
  const toggleFile = (on: boolean): void => {
    const next = { ...step }
    if (on) {
      next.file = { kind: 'task', title: FILED_ISSUE_TITLE }
    } else {
      delete next.file
      delete next.relate
    }
    onChange(next)
  }
  const patchFile = (patch: Partial<NonNullable<IssueActionStep['file']>>): void => {
    if (file) {
      onChange({ ...step, file: { ...file, ...patch } })
    }
  }
  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-medium">
          {translate('issues.workflows.step.fileIssue', 'File a new issue')}
        </p>
        <Switch
          checked={file !== undefined}
          aria-label={translate('issues.workflows.step.fileIssue', 'File a new issue')}
          onCheckedChange={toggleFile}
        />
      </div>
      {file ? (
        <>
          <FieldRow label={translate('issues.workflows.step.fileKind', 'Kind')}>
            <OptionSelect
              value={file.kind}
              options={kindOptions(false)}
              ariaLabel={translate('issues.workflows.step.fileKind', 'Kind')}
              onChange={(value) => {
                const kind = ISSUE_KINDS.find((candidate) => candidate === value)
                if (kind) {
                  patchFile({ kind })
                }
              }}
            />
          </FieldRow>
          <TextField
            label={translate('issues.workflows.step.fileTitle', 'Title')}
            value={file.title}
            error={errors('issue_action.file.title')}
            onChange={(value) => patchFile({ title: value ?? '' })}
          />
          <FieldRow label={translate('issues.workflows.step.filePriority', 'Priority')}>
            <OptionSelect
              value={file.priority ?? UNSET}
              options={priorityOptions()}
              ariaLabel={translate('issues.workflows.step.filePriority', 'Priority')}
              onChange={(value) =>
                patchFile({ priority: ISSUE_PRIORITIES.find((candidate) => candidate === value) })
              }
            />
          </FieldRow>
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs">
              {translate('issues.workflows.step.relate', 'Relate it to this issue')}
            </p>
            <Switch
              checked={step.relate !== undefined}
              aria-label={translate('issues.workflows.step.relate', 'Relate it to this issue')}
              onCheckedChange={(on) => {
                const next = { ...step }
                if (on) {
                  next.relate = { relation: 'related', to: 'filed' }
                } else {
                  delete next.relate
                }
                onChange(next)
              }}
            />
          </div>
          {step.relate ? (
            <OptionSelect
              value={step.relate.relation}
              options={ISSUE_RELATION_KINDS.map((value) => ({
                value,
                label: relationLabel(value)
              }))}
              ariaLabel={translate('issues.workflows.step.relation', 'Relation')}
              onChange={(relation) => onChange({ ...step, relate: { relation, to: 'filed' } })}
            />
          ) : null}
        </>
      ) : null}
    </div>
  )
}

/** Fields of a notify step: where it goes and what it says. */
export function NotifyFields({
  step,
  errors,
  onChange
}: {
  step: NotifyStep
  errors: FieldErrors
  onChange: (next: NotifyStep) => void
}): React.JSX.Element {
  const labels: Record<WorkflowNotifyTarget, string> = {
    desktop: translate('issues.workflows.step.notifyDesktop', 'Desktop'),
    mobile: translate('issues.workflows.step.notifyMobile', 'Mobile')
  }
  return (
    <div className="space-y-4">
      <FieldRow label={translate('issues.workflows.step.notifyTo', 'Tell me on')}>
        <ToggleGroup
          type="multiple"
          variant="outline"
          size="sm"
          value={step.to}
          aria-label={translate('issues.workflows.step.notifyTo', 'Tell me on')}
          onValueChange={(next) =>
            onChange({
              ...step,
              to: WORKFLOW_NOTIFY_TARGETS.filter((target) => next.includes(target))
            })
          }
        >
          {WORKFLOW_NOTIFY_TARGETS.map((target) => (
            <ToggleGroupItem key={target} value={target}>
              {labels[target]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <FieldError message={errors('notify.to') ?? errors('notify')} />
      </FieldRow>
      <FieldRow
        label={translate('issues.workflows.step.notifyText', 'Message')}
        hint={tokensHint()}
      >
        <Textarea
          value={step.text ?? ''}
          rows={3}
          aria-label={translate('issues.workflows.step.notifyText', 'Message')}
          onChange={(event) => {
            const next = { ...step }
            if (event.target.value.length > 0) {
              next.text = event.target.value
            } else {
              delete next.text
            }
            onChange(next)
          }}
        />
        <FieldError message={errors('notify.text')} />
      </FieldRow>
    </div>
  )
}
