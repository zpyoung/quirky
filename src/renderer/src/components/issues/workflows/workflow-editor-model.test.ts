import { describe, expect, it } from 'vitest'
import type { WorkflowDefinition } from '../../../../../shared/issues/workflows/workflow-types'
import { insertStepOnEdge, primaryEdgeOf } from './workflow-editor-model'

function definitionWithStepNamedTrigger(): WorkflowDefinition {
  return {
    id: 'collide',
    name: 'Collide',
    claimsIssue: true,
    approval: 'ask',
    maxActive: 1,
    trigger: { type: 'issue', match: {}, acceptAutomationFiled: false },
    start: 'trigger',
    steps: {
      trigger: { type: 'notify', to: ['desktop'], next: 'end' }
    }
  }
}

describe('insertStepOnEdge with a step named trigger', () => {
  it('rewires the step output and leaves the workflow start alone', () => {
    const inserted = insertStepOnEdge(
      definitionWithStepNamedTrigger(),
      { from: 'trigger', output: 'next' },
      'notify'
    )
    expect(inserted.definition.start).toBe('trigger')
    expect(inserted.definition.steps.trigger).toMatchObject({ next: inserted.stepId })
    expect(inserted.definition.steps[inserted.stepId]).toMatchObject({ next: 'end' })
  })

  it('still rewires start for the trigger own edge', () => {
    const inserted = insertStepOnEdge(
      definitionWithStepNamedTrigger(),
      { from: 'trigger', output: 'start' },
      'notify'
    )
    expect(inserted.definition.start).toBe(inserted.stepId)
    expect(inserted.definition.steps[inserted.stepId]).toMatchObject({ next: 'trigger' })
    expect(inserted.definition.steps.trigger).toMatchObject({ next: 'end' })
  })

  it('uses the step output as the toolbar edge for a selected step named trigger', () => {
    expect(primaryEdgeOf(definitionWithStepNamedTrigger(), 'trigger')).toEqual({
      from: 'trigger',
      output: 'next'
    })
  })
})
