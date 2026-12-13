import React, { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { translate } from '@/i18n/i18n'
import {
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES
} from '../../../../../shared/issues/issue-types'
import type { IssueCriteria } from '../../../../../shared/issues/workflows/workflow-types'
import { IssuesFilterChip, type IssuesFilterOption } from '../IssuesFilterChip'
import { issueKindLabel, issuePriorityLabel, issueStatusLabel } from '../issue-display'
import { CommaListInput } from './workflow-editor-fields'

type CriterionKey = keyof IssueCriteria

const CRITERION_ORDER: readonly CriterionKey[] = [
  'kind',
  'priority',
  'status',
  'labelsAny',
  'labelsAll',
  'labelsNone',
  'filedBy',
  'location'
]

function criterionLabel(key: CriterionKey): string {
  switch (key) {
    case 'kind':
      return translate('issues.workflows.criteria.kind', 'Kind')
    case 'priority':
      return translate('issues.workflows.criteria.priority', 'Priority')
    case 'status':
      return translate('issues.workflows.criteria.status', 'Status')
    case 'labelsAny':
      return translate('issues.workflows.criteria.labelsAny', 'Has any label')
    case 'labelsAll':
      return translate('issues.workflows.criteria.labelsAll', 'Has all labels')
    case 'labelsNone':
      return translate('issues.workflows.criteria.labelsNone', 'Has none of the labels')
    case 'filedBy':
      return translate('issues.workflows.criteria.filedBy', 'Filed by')
    case 'location':
      return translate('issues.workflows.criteria.location', 'Location')
  }
}

function filedByOptions(): IssuesFilterOption<'human' | 'agent'>[] {
  return [
    { value: 'human', label: translate('issues.workflows.criteria.filedByHuman', 'A person') },
    { value: 'agent', label: translate('issues.workflows.criteria.filedByAgent', 'An agent') }
  ]
}

function withoutKey(criteria: IssueCriteria, key: CriterionKey): IssueCriteria {
  const next = { ...criteria }
  delete next[key]
  return next
}

function withLabelList(
  criteria: IssueCriteria,
  key: 'labelsAny' | 'labelsAll' | 'labelsNone',
  names: string[]
): IssueCriteria {
  if (names.length === 0) {
    return withoutKey(criteria, key)
  }
  switch (key) {
    case 'labelsAny':
      return { ...criteria, labelsAny: names }
    case 'labelsAll':
      return { ...criteria, labelsAll: names }
    case 'labelsNone':
      return { ...criteria, labelsNone: names }
  }
}

function EnumRow<TValue extends string>({
  label,
  options,
  selected,
  onChange
}: {
  label: string
  options: readonly IssuesFilterOption<TValue>[]
  selected: readonly TValue[]
  onChange: (next: TValue[]) => void
}): React.JSX.Element {
  const names = options
    .filter((option) => selected.includes(option.value))
    .map((option) => option.label)
    .join(', ')
  return (
    <IssuesFilterChip
      label={names || label}
      options={options}
      selected={selected}
      onChange={onChange}
    />
  )
}

const NO_EXTRA_ADD_ITEMS: readonly { label: string; onSelect: () => void }[] = []

type WorkflowCriteriaFieldsProps = {
  criteria: IssueCriteria
  onChange: (next: IssueCriteria) => void
  /** Extra entries for the Add menu, for conditions that live beside the criteria. */
  extraAddItems?: readonly { label: string; onSelect: () => void }[]
  /** Rows rendered between the criteria and the Add button. */
  children?: React.ReactNode
}

/** Criteria as removable rows with an Add menu; shared by the trigger's match and a condition step. */
export function WorkflowCriteriaFields({
  criteria,
  onChange,
  extraAddItems = NO_EXTRA_ADD_ITEMS,
  children
}: WorkflowCriteriaFieldsProps): React.JSX.Element {
  const [pending, setPending] = useState<CriterionKey[]>([])
  const shown = CRITERION_ORDER.filter(
    (key) => criteria[key] !== undefined || pending.includes(key)
  )
  const addable = CRITERION_ORDER.filter((key) => !shown.includes(key))

  const remove = (key: CriterionKey): void => {
    setPending((current) => current.filter((candidate) => candidate !== key))
    onChange(withoutKey(criteria, key))
  }

  const addCriterion = (key: CriterionKey): void => {
    switch (key) {
      case 'kind':
        return onChange({ ...criteria, kind: [ISSUE_KINDS[0]] })
      case 'priority':
        return onChange({ ...criteria, priority: ['high'] })
      case 'status':
        return onChange({ ...criteria, status: [ISSUE_STATUSES[0]] })
      case 'filedBy':
        return onChange({ ...criteria, filedBy: ['human'] })
      default:
        return setPending((current) => [...current, key])
    }
  }

  const commitList = (key: 'labelsAny' | 'labelsAll' | 'labelsNone', names: string[]): void => {
    setPending((current) => current.filter((candidate) => candidate !== key))
    onChange(withLabelList(criteria, key, names))
  }

  const control = (key: CriterionKey): React.ReactNode => {
    switch (key) {
      case 'kind':
        return (
          <EnumRow
            label={criterionLabel(key)}
            options={ISSUE_KINDS.map((value) => ({ value, label: issueKindLabel(value) }))}
            selected={criteria.kind ?? []}
            onChange={(next) =>
              onChange(next.length > 0 ? { ...criteria, kind: next } : withoutKey(criteria, key))
            }
          />
        )
      case 'priority':
        return (
          <EnumRow
            label={criterionLabel(key)}
            options={ISSUE_PRIORITIES.map((value) => ({ value, label: issuePriorityLabel(value) }))}
            selected={criteria.priority ?? []}
            onChange={(next) =>
              onChange(
                next.length > 0 ? { ...criteria, priority: next } : withoutKey(criteria, key)
              )
            }
          />
        )
      case 'status':
        return (
          <EnumRow
            label={criterionLabel(key)}
            options={ISSUE_STATUSES.map((value) => ({ value, label: issueStatusLabel(value) }))}
            selected={criteria.status ?? []}
            onChange={(next) =>
              onChange(next.length > 0 ? { ...criteria, status: next } : withoutKey(criteria, key))
            }
          />
        )
      case 'filedBy':
        return (
          <EnumRow
            label={criterionLabel(key)}
            options={filedByOptions()}
            selected={criteria.filedBy ?? []}
            onChange={(next) =>
              onChange(next.length > 0 ? { ...criteria, filedBy: next } : withoutKey(criteria, key))
            }
          />
        )
      case 'labelsAny':
      case 'labelsAll':
      case 'labelsNone':
        return (
          <CommaListInput
            value={criteria[key] ?? []}
            ariaLabel={criterionLabel(key)}
            placeholder={translate(
              'issues.workflows.criteria.labelsPlaceholder',
              'needs-design, flaky'
            )}
            onCommit={(names) => commitList(key, names)}
          />
        )
      case 'location':
        return (
          <Input
            value={criteria.location ?? ''}
            aria-label={criterionLabel(key)}
            placeholder={translate('issues.workflows.criteria.locationPlaceholder', 'src/main/**')}
            className="h-8 text-xs"
            onChange={(event) => {
              const next = event.target.value
              if (next.length === 0) {
                setPending((current) => (current.includes(key) ? current : [...current, key]))
              }
              onChange(
                next.length > 0 ? { ...criteria, location: next } : withoutKey(criteria, key)
              )
            }}
          />
        )
    }
  }

  return (
    <div className="space-y-2" data-slot="workflow-criteria">
      {shown.map((key) => (
        <div key={key} className="flex items-center gap-2" data-criterion={key}>
          <span className="w-28 shrink-0 text-xs text-muted-foreground">{criterionLabel(key)}</span>
          <div className="min-w-0 flex-1">{control(key)}</div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={translate('issues.workflows.criteria.remove', 'Remove criterion')}
            onClick={() => remove(key)}
          >
            <X className="size-3" />
          </Button>
        </div>
      ))}
      {children}
      {addable.length + extraAddItems.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="xs">
              <Plus className="size-3" />
              {translate('issues.workflows.criteria.add', 'Add criterion')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {addable.map((key) => (
              <DropdownMenuItem key={key} onSelect={() => addCriterion(key)}>
                {criterionLabel(key)}
              </DropdownMenuItem>
            ))}
            {extraAddItems.map((item) => (
              <DropdownMenuItem key={item.label} onSelect={item.onSelect}>
                {item.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  )
}
