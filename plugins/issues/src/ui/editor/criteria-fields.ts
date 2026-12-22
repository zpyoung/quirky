import { button, element } from '../controls.js'
import { ISSUE_KINDS, ISSUE_PRIORITIES, ISSUE_STATUSES } from '../../issue-types'
import type { IssueCriteria } from '../../workflows/workflow-types'
import { checkGroup, labelled, listInput, selectInput, textInput, type Option } from './dom'
import { t } from './editor-text'

type CriterionKey = keyof IssueCriteria

export const valueOptions = (values: readonly string[]): Option[] =>
  values.map((value) => [value, t(value.replaceAll('_', ' '))] as const)

const CRITERIA: readonly { key: CriterionKey; field: string; label: () => string }[] = [
  { key: 'kind', field: 'kind', label: () => t('Kind') },
  { key: 'priority', field: 'priority', label: () => t('Priority') },
  { key: 'status', field: 'status', label: () => t('Status') },
  { key: 'labelsAny', field: 'labels_any', label: () => t('Has any label') },
  { key: 'labelsAll', field: 'labels_all', label: () => t('Has all labels') },
  { key: 'labelsNone', field: 'labels_none', label: () => t('Has none of the labels') },
  { key: 'filedBy', field: 'filed_by', label: () => t('Filed by') },
  { key: 'location', field: 'location', label: () => t('Location') }
]

type Props = {
  criteria: () => IssueCriteria
  onChange: (next: IssueCriteria) => void
  /** Keeps this list's empty rows apart from another step's. */
  scope: string
  pending: Set<string>
  problemPrefix: string
  redraw: () => void
}

/** Choosing nothing removes the criterion from the file, because an empty list is not valid. */
function withCriterion(criteria: IssueCriteria, key: CriterionKey, value: unknown): IssueCriteria {
  const next: Record<string, unknown> = { ...criteria }
  const empty = value === '' || (Array.isArray(value) && value.length === 0)
  if (empty) {
    delete next[key]
  } else {
    next[key] = value
  }
  return next
}

/** Criteria as removable rows; shared by the trigger's match and a condition step. */
export function criteriaFields(props: Props): HTMLElement {
  const { scope, pending } = props
  const criteria = props.criteria()
  const slot = (key: CriterionKey): string => `${scope}:${key}`
  const set = (key: CriterionKey, value: unknown): void => {
    pending.add(slot(key))
    props.onChange(withCriterion(props.criteria(), key, value))
  }
  const shown = CRITERIA.filter(({ key }) => criteria[key] !== undefined || pending.has(slot(key)))
  const control = ({ key, field, label }: (typeof CRITERIA)[number]): HTMLElement => {
    const problem = `${props.problemPrefix}.${field}`
    const current = props.criteria()
    const enums = {
      kind: valueOptions(ISSUE_KINDS),
      priority: valueOptions(ISSUE_PRIORITIES),
      status: valueOptions(ISSUE_STATUSES),
      filedBy: [
        ['human', t('A person')],
        ['agent', t('An agent')]
      ] as const
    }
    if (key === 'location') {
      return labelled(
        label(),
        textInput(current.location ?? '', (value) => set(key, value), {
          placeholder: 'src/main/**'
        }),
        { problem }
      )
    }
    if (key === 'kind' || key === 'priority' || key === 'status' || key === 'filedBy') {
      return checkGroup(
        label(),
        enums[key],
        current[key] ?? [],
        (values) => set(key, values),
        problem
      )
    }
    return labelled(
      label(),
      listInput(current[key] ?? [], (names) => set(key, names)),
      { problem, hint: t('Separate with commas') }
    )
  }
  const rows = shown.map((criterion) => {
    const remove = button(
      t('Remove'),
      () => {
        pending.delete(slot(criterion.key))
        props.onChange(withCriterion(props.criteria(), criterion.key, ''))
        props.redraw()
      },
      'wf-remove'
    )
    remove.setAttribute('aria-label', t('Remove criterion {name}', { name: criterion.label() }))
    return element('div', { class: 'wf-criterion' }, control(criterion), remove)
  })
  const addable = CRITERIA.filter((criterion) => !shown.includes(criterion))
  const add = selectInput(
    '',
    [['', t('Choose…')], ...addable.map(({ key, label }) => [key, label()] as const)],
    (key) => {
      const criterion = addable.find((candidate) => candidate.key === key)
      if (criterion) {
        pending.add(slot(criterion.key))
        props.redraw()
      }
    }
  )
  return element(
    'div',
    { class: 'wf-group' },
    rows.length === 0 && element('p', { class: 'muted' }, t('Any issue')),
    rows,
    addable.length > 0 && labelled(t('Add criterion'), add)
  )
}
