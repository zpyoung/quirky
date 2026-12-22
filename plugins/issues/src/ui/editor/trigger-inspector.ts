import { button, element } from '../controls.js'
import {
  WORKFLOW_MAX_ACTIVE_LIMIT,
  WORKFLOW_TIME_CONDITION_MAX_DAYS,
  type WorkflowTrigger
} from '../../workflows/workflow-types'
import { criteriaFields } from './criteria-fields'
import { checkbox, labelled, numberInput, selectInput, type Option } from './dom'
import { t } from './editor-text'
import type { InspectorContext } from './inspector-context'

const DEFAULT_TIME_DAYS = 7

export const approvalOptions = (): Option[] => [
  ['ask', t('Ask first')],
  ['auto', t('Start automatically')]
]

/** What the trigger matches, how a start is approved and how many runs go at once. */
export function triggerInspector(context: InspectorContext, redraw: () => void): HTMLElement {
  const definition = context.definition()
  const { trigger } = definition
  const patch = (next: Partial<WorkflowTrigger>): void => {
    const current = context.definition()
    context.change({ ...current, trigger: { ...current.trigger, ...next } })
  }
  const time = (
    key: 'untouchedDays' | 'inStatusDays',
    label: string,
    add: string,
    problem: string
  ): HTMLElement => {
    const days = trigger[key]
    if (days === undefined) {
      return button(add, () => {
        patch({ [key]: DEFAULT_TIME_DAYS })
        redraw()
      })
    }
    const remove = button(t('Remove'), () => {
      const current = context.definition()
      const next = { ...current.trigger }
      delete next[key]
      context.change({ ...current, trigger: next })
      redraw()
    })
    remove.setAttribute('aria-label', t('Remove criterion {name}', { name: label }))
    return element(
      'div',
      { class: 'wf-criterion' },
      labelled(
        label,
        numberInput(days, WORKFLOW_TIME_CONDITION_MAX_DAYS, (value) => patch({ [key]: value })),
        { problem }
      ),
      remove
    )
  }
  return element(
    'div',
    { class: 'wf-group' },
    element('small', { class: 'wf-error', 'data-problem': '*' }),
    element('h3', {}, t('Match')),
    criteriaFields({
      criteria: () => context.definition().trigger.match,
      onChange: (match) => patch({ match }),
      scope: 'trigger',
      pending: context.pendingCriteria,
      problemPrefix: 'trigger.match',
      redraw
    }),
    element('h3', {}, t('Time crossings')),
    time(
      'untouchedDays',
      t('Untouched for (days)'),
      t('Add: untouched for N days'),
      'trigger.untouched_days'
    ),
    time(
      'inStatusDays',
      t('In status for (days)'),
      t('Add: in status for N days'),
      'trigger.in_status_days'
    ),
    checkbox(t('Match issues filed by automation'), trigger.acceptAutomationFiled, (value) =>
      patch({ acceptAutomationFiled: value })
    ),
    !context.folder &&
      element(
        'p',
        { class: 'muted' },
        t('Issues an agent filed from an unmerged branch wait until that branch merges.')
      ),
    element('h3', {}, t('Start work')),
    labelled(
      t('Approval'),
      selectInput(definition.approval, approvalOptions(), (value) =>
        context.change({
          ...context.definition(),
          approval: value === 'auto' ? 'auto' : 'ask'
        })
      ),
      { problem: 'approval', hint: t('A start-work step can override this.') }
    ),
    labelled(
      t('Max active work'),
      numberInput(definition.maxActive, WORKFLOW_MAX_ACTIVE_LIMIT, (maxActive) =>
        context.change({ ...context.definition(), maxActive })
      ),
      { problem: 'max_active', hint: t("Waits don't count.") }
    )
  )
}
