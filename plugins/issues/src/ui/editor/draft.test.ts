import { describe, expect, it } from 'vitest'
import { moveStep, renameStep } from './editor-model'
import { applyDefinitionToYaml, evaluateWorkflowDraft } from './draft'

const YAML = `id: notes
name: Notes # keep me
claims_issue: false
approval: ask
max_active: 1
trigger:
  type: issue
  match: {}
  accept_automation_filed: false
start: first
steps:
  # tells the owner
  first:
    notify: { to: [desktop] }
    next: second
  second:
    notify: { to: [mobile] }
    next: end
`

function definitionOf(yaml: string) {
  const { definition } = evaluateWorkflowDraft('notes', yaml)
  if (!definition) {
    throw new Error('fixture does not parse')
  }
  return definition
}

describe('applyDefinitionToYaml', () => {
  it('keeps comments through a rename and rewires the start', () => {
    const next = renameStep(definitionOf(YAML), 'first', 'tell-owner')
    const yaml = applyDefinitionToYaml(YAML, next, { from: 'first', to: 'tell-owner' })
    expect(yaml).toContain('# keep me')
    expect(yaml).toContain('# tells the owner')
    expect(definitionOf(yaml).start).toBe('tell-owner')
  })

  it('writes a moved step in its new place', () => {
    const yaml = applyDefinitionToYaml(YAML, moveStep(definitionOf(YAML), 'second', -1))
    expect(Object.keys(definitionOf(yaml).steps)).toEqual(['second', 'first'])
    expect(yaml).toContain('# tells the owner')
  })
})
