import { element } from '../controls.js'
import {
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  ISSUE_RELATION_KINDS,
  ISSUE_STATUSES
} from '../../issue-types'
import {
  WORKFLOW_NOTIFY_TARGETS,
  WORKFLOW_TIME_CONDITION_MAX_DAYS,
  WORKFLOW_WAIT_KINDS,
  type IssueActionSet,
  type WorkflowStep,
  type WorkflowWaitKind
} from '../../workflows/workflow-types'
import { valueOptions } from './criteria-fields'
import {
  checkbox,
  checkGroup,
  labelled,
  listInput,
  numberInput,
  selectInput,
  textArea,
  textInput,
  type Option
} from './dom'
import { t } from './editor-text'

type WaitStep = Extract<WorkflowStep, { type: 'wait' }>
type IssueActionStep = Extract<WorkflowStep, { type: 'issue_action' }>
type NotifyStep = Extract<WorkflowStep, { type: 'notify' }>

const DEFAULT_WAIT_DAYS = 7
const FILED_ISSUE_TITLE = '{{issue.title}}'
const TOKENS =
  '{{issue.id}} {{issue.title}} {{issue.kind}} {{issue.priority}} {{run.pr}} {{step.error}} {{workflow.name}}'
const tokensHint = (): string => t('Placeholders you can use: {tokens}', { tokens: TOKENS })

function waitLabel(kind: WorkflowWaitKind): string {
  switch (kind) {
    case 'pr_merged':
      return t('PR merges')
    case 'branch_merged':
      return t('Branch merges')
    case 'approval':
      return t('Approval')
    case 'days':
      return t('Days pass')
  }
}

export function waitFields(
  step: () => WaitStep,
  change: (next: WaitStep, redraw?: boolean) => void
): HTMLElement {
  const current = step()
  return element(
    'div',
    { class: 'wf-group' },
    labelled(
      t('Wait for'),
      selectInput(
        current.for,
        WORKFLOW_WAIT_KINDS.map((kind) => [kind, waitLabel(kind)] as const),
        (value) => {
          const kind = WORKFLOW_WAIT_KINDS.find((candidate) => candidate === value)
          if (!kind) {
            return
          }
          const next: WaitStep = { ...step(), for: kind }
          if (kind === 'days') {
            next.days ??= DEFAULT_WAIT_DAYS
          } else {
            delete next.days
          }
          change(next, true)
        }
      ),
      { problem: 'wait.for' }
    ),
    current.for === 'days' &&
      labelled(
        t('Days to wait'),
        numberInput(current.days ?? DEFAULT_WAIT_DAYS, WORKFLOW_TIME_CONDITION_MAX_DAYS, (days) =>
          change({ ...step(), days })
        ),
        { problem: 'wait.days' }
      ),
    labelled(
      t('Give up after'),
      textInput(current.timeout, (timeout) => change({ ...step(), timeout })),
      {
        problem: 'wait.timeout',
        hint: t('A whole number of days or hours, like 7d or 12h.')
      }
    )
  )
}

/** A select whose empty choice leaves the field out of the file. */
function optionalSelect(
  label: string,
  value: string | undefined,
  options: readonly Option[],
  problem: string,
  onChange: (next: string) => void
): HTMLElement {
  return labelled(label, selectInput(value ?? '', [['', t('No change')], ...options], onChange), {
    problem
  })
}

export function issueActionFields(
  step: () => IssueActionStep,
  change: (next: IssueActionStep, redraw?: boolean) => void
): HTMLElement {
  const current = step()
  const set = current.set ?? {}
  const patchSet = (patch: (set: IssueActionSet) => IssueActionSet): void => {
    const next = { ...step() }
    const changed = patch({ ...next.set })
    for (const key of ['addLabels', 'removeLabels'] as const) {
      if (changed[key]?.length === 0) {
        delete changed[key]
      }
    }
    if (Object.values(changed).some((value) => value !== undefined)) {
      next.set = changed
    } else {
      delete next.set
    }
    change(next)
  }
  const patchFile = (patch: Partial<NonNullable<IssueActionStep['file']>>): void => {
    const latest = step()
    if (latest.file) {
      change({ ...latest, file: { ...latest.file, ...patch } })
    }
  }
  const { file } = current
  return element(
    'div',
    { class: 'wf-group' },
    labelled(
      t('Comment'),
      textArea(current.comment ?? '', (comment) => {
        const next = { ...step() }
        if (comment === '') {
          delete next.comment
        } else {
          next.comment = comment
        }
        change(next)
      }),
      { problem: 'issue_action.comment', hint: tokensHint() }
    ),
    element('h3', {}, t('Change the issue')),
    optionalSelect(
      t('Set status'),
      set.status,
      valueOptions(ISSUE_STATUSES),
      'issue_action.set.status',
      (value) =>
        patchSet((next) => ({ ...next, status: ISSUE_STATUSES.find((item) => item === value) }))
    ),
    optionalSelect(
      t('Set priority'),
      set.priority,
      valueOptions(ISSUE_PRIORITIES),
      'issue_action.set.priority',
      (value) =>
        patchSet((next) => ({
          ...next,
          priority: ISSUE_PRIORITIES.find((item) => item === value)
        }))
    ),
    optionalSelect(
      t('Set kind'),
      set.kind,
      valueOptions(ISSUE_KINDS),
      'issue_action.set.kind',
      (value) => patchSet((next) => ({ ...next, kind: ISSUE_KINDS.find((item) => item === value) }))
    ),
    labelled(
      t('Add labels'),
      listInput(set.addLabels ?? [], (addLabels) => patchSet((next) => ({ ...next, addLabels }))),
      { problem: 'issue_action.set.add_labels' }
    ),
    labelled(
      t('Remove labels'),
      listInput(set.removeLabels ?? [], (removeLabels) =>
        patchSet((next) => ({ ...next, removeLabels }))
      ),
      { problem: 'issue_action.set.remove_labels' }
    ),
    checkbox(t('File a new issue'), file !== undefined, (on) => {
      const next = { ...step() }
      if (on) {
        next.file = { kind: 'task', title: FILED_ISSUE_TITLE }
      } else {
        delete next.file
        delete next.relate
      }
      change(next, true)
    }),
    file && [
      labelled(
        t('New issue kind'),
        selectInput(file.kind, valueOptions(ISSUE_KINDS), (value) => {
          const kind = ISSUE_KINDS.find((item) => item === value)
          if (kind) {
            patchFile({ kind })
          }
        }),
        { problem: 'issue_action.file.kind' }
      ),
      labelled(
        t('New issue title'),
        textInput(file.title, (title) => patchFile({ title })),
        { problem: 'issue_action.file.title' }
      ),
      labelled(
        t('New issue description'),
        textArea(file.description ?? '', (description) =>
          patchFile({ description: description === '' ? undefined : description })
        ),
        { problem: 'issue_action.file.description' }
      ),
      labelled(
        t('New issue priority'),
        selectInput(
          file.priority ?? '',
          [['', t('None')], ...valueOptions(ISSUE_PRIORITIES)],
          (value) => patchFile({ priority: ISSUE_PRIORITIES.find((item) => item === value) })
        ),
        { problem: 'issue_action.file.priority' }
      ),
      labelled(
        t('New issue labels'),
        listInput(file.labels ?? [], (labels) =>
          patchFile({ labels: labels.length > 0 ? labels : undefined })
        ),
        { problem: 'issue_action.file.labels' }
      ),
      labelled(
        t('Relate it to this issue'),
        selectInput(
          current.relate?.relation ?? '',
          [['', t('Not related')], ...valueOptions(ISSUE_RELATION_KINDS)],
          (value) => {
            const next = { ...step() }
            const relation = ISSUE_RELATION_KINDS.find((item) => item === value)
            if (relation) {
              next.relate = { relation, to: 'filed' }
            } else {
              delete next.relate
            }
            change(next)
          }
        ),
        { problem: 'issue_action.relate' }
      )
    ]
  )
}

export function notifyFields(
  step: () => NotifyStep,
  change: (next: NotifyStep) => void
): HTMLElement {
  const current = step()
  return element(
    'div',
    { class: 'wf-group' },
    checkGroup(
      t('Tell me on'),
      [
        ['desktop', t('Desktop')],
        ['mobile', t('Mobile')]
      ],
      current.to,
      (chosen) =>
        change({
          ...step(),
          to: WORKFLOW_NOTIFY_TARGETS.filter((target) => chosen.includes(target))
        }),
      'notify.to'
    ),
    labelled(
      t('Message'),
      textArea(current.text ?? '', (text) => {
        const next = { ...step() }
        if (text === '') {
          delete next.text
        } else {
          next.text = text
        }
        change(next)
      }),
      { problem: 'notify.text', hint: tokensHint() }
    )
  )
}
