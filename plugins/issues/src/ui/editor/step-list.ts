import { button, element } from '../controls.js'
import { workflowStepOutputs, type WorkflowDefinition } from '../../workflows/workflow-types'
import { workflowSelectionKeyOfStep } from './canvas-layout'
import {
  WORKFLOW_TRIGGER_ID,
  workflowKindLabel,
  workflowOutputFieldLabel,
  workflowStepKindLine,
  workflowStepSummary
} from './editor-model'
import { t } from './editor-text'

/** The graph as an ordered list, for screen readers and anyone who prefers text. */
export function stepList(
  definition: WorkflowDefinition,
  onSelect: (key: string) => void,
  open: boolean
): HTMLElement {
  const target = (ref: string): string => (ref === 'end' ? workflowKindLabel('end') : ref)
  const item = (key: string, name: string, links: string[]): HTMLElement => {
    const select = button(name, () => onSelect(key))
    select.dataset.focus = `list:${key}`
    return element('li', {}, select, element('small', { class: 'muted' }, links.join(' · ')))
  }
  const node = element(
    'details',
    { class: 'wf-list', open },
    element('summary', {}, t('Steps as a list')),
    element(
      'ol',
      {},
      item(WORKFLOW_TRIGGER_ID, `${workflowKindLabel('trigger')}: ${t('Issue starts matching')}`, [
        `${workflowOutputFieldLabel('start')} → ${target(definition.start)}`
      ]),
      Object.entries(definition.steps).map(([stepId, step]) =>
        item(
          workflowSelectionKeyOfStep(stepId),
          `${stepId}: ${workflowStepKindLine(step)}, ${workflowStepSummary(step)}`,
          workflowStepOutputs(step).map(
            (output) => `${workflowOutputFieldLabel(output.field)} → ${target(output.target)}`
          )
        )
      )
    )
  )
  return node
}
