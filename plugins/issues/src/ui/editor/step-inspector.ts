import { button, element } from '../controls.js'
import {
  WORKFLOW_END_STEP,
  workflowStepOutputs,
  type WorkflowStep
} from '../../workflows/workflow-types'
import { actionFields } from './action-fields'
import { workflowSelectionKeyOfStep } from './canvas-layout'
import { criteriaFields } from './criteria-fields'
import { labelled, selectInput, textInput, type Option } from './dom'
import {
  moveStep,
  removeStep,
  renameStep,
  setStepOutput,
  workflowKindLabel,
  workflowOutputFieldLabel
} from './editor-model'
import { t } from './editor-text'
import type { InspectorContext } from './inspector-context'
import { issueActionFields, notifyFields, waitFields } from './step-fields'

const OUTPUTS: Record<WorkflowStep['type'], { required: string[]; optional: string[] }> = {
  condition: { required: ['yes', 'no'], optional: [] },
  action: { required: ['done'], optional: ['failed'] },
  wait: { required: ['met'], optional: ['not_met'] },
  issue_action: { required: ['next'], optional: ['failed'] },
  notify: { required: ['next'], optional: [] }
}

function outputFields(
  context: InspectorContext,
  stepId: string,
  step: WorkflowStep,
  replace: (next: WorkflowStep) => void
): HTMLElement[] {
  const targets = new Map(workflowStepOutputs(step).map(({ field, target }) => [field, target]))
  const steps: Option[] = [
    [WORKFLOW_END_STEP, workflowKindLabel('end')],
    ...Object.keys(context.definition().steps)
      .filter((id) => id !== stepId)
      .map((id) => [id, id] as const)
  ]
  const { required, optional } = OUTPUTS[step.type]
  return [...required, ...optional].map((field) => {
    const unset = optional.includes(field)
    return labelled(
      workflowOutputFieldLabel(field),
      selectInput(
        targets.get(field) ?? '',
        unset ? [['', t('Ends the run')], ...steps] : steps,
        (value) => {
          const latest = context.definition().steps[stepId]
          if (latest) {
            replace(setStepOutput(latest, field, value === '' ? undefined : value))
          }
        }
      ),
      { problem: field }
    )
  })
}

/** Id, settings, connections and position of the selected step. */
export function stepInspector(
  context: InspectorContext,
  stepId: string,
  redraw: () => void
): HTMLElement | null {
  const step = context.definition().steps[stepId]
  if (!step) {
    return null
  }
  const replace = (next: WorkflowStep, rebuild = false): void => {
    const definition = context.definition()
    context.change({ ...definition, steps: { ...definition.steps, [stepId]: next } }, { rebuild })
  }
  const latest = <T extends WorkflowStep['type']>(
    type: T,
    fallback: Extract<WorkflowStep, { type: T }>
  ) => {
    return (): Extract<WorkflowStep, { type: T }> => {
      const found = context.definition().steps[stepId]
      const matches = (value: WorkflowStep): value is Extract<WorkflowStep, { type: T }> =>
        value.type === type
      return found && matches(found) ? found : fallback
    }
  }
  const settings = (): HTMLElement => {
    switch (step.type) {
      case 'condition':
        return criteriaFields({
          criteria: () => latest('condition', step)().when,
          onChange: (when) => replace({ ...latest('condition', step)(), when }),
          scope: `step:${stepId}`,
          pending: context.pendingCriteria,
          problemPrefix: 'condition',
          redraw
        })
      case 'action':
        return actionFields(latest('action', step), replace, context.options, context.folder)
      case 'wait':
        return waitFields(latest('wait', step), replace)
      case 'issue_action':
        return issueActionFields(latest('issue_action', step), replace)
      case 'notify':
        return notifyFields(latest('notify', step), replace)
    }
  }
  const rename = textInput(stepId, () => {})
  rename.addEventListener('change', () => {
    const next = rename instanceof HTMLInputElement ? rename.value.trim() : stepId
    const definition = context.definition()
    const renamed = next ? renameStep(definition, stepId, next) : definition
    if (renamed === definition) {
      redraw()
      return
    }
    context.change(renamed, { rename: { from: stepId, to: next } })
    context.select(workflowSelectionKeyOfStep(next))
  })
  const order = Object.keys(context.definition().steps)
  const move = (label: string, delta: -1 | 1): HTMLElement => {
    const node = button(label, () =>
      context.change(moveStep(context.definition(), stepId, delta), { rebuild: true })
    )
    const at = order.indexOf(stepId) + delta
    if (at < 0 || at >= order.length) {
      node.setAttribute('disabled', '')
    }
    node.dataset.focus = `move:${delta}`
    return node
  }
  const kind = step.type === 'action' ? step.action : step.type
  return element(
    'div',
    { class: 'wf-group' },
    element('h2', {}, workflowKindLabel(kind)),
    element('small', { class: 'wf-error', 'data-problem': '*' }),
    labelled(t('Step id'), rename),
    settings(),
    element('h3', {}, t('Connections')),
    outputFields(context, stepId, step, replace),
    element(
      'div',
      { class: 'actions' },
      move(t('Move earlier'), -1),
      move(t('Move later'), 1),
      button(t('Remove step'), () => {
        context.change(removeStep(context.definition(), stepId))
        context.select(null)
      })
    )
  )
}
