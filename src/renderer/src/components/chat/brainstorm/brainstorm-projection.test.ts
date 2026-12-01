import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import { splitSpecSections } from './brainstorm-spec-sections'
import { mockReviewDocument, readMockScreens } from './brainstorm-mock-document'
import { selectBrainstorm } from './brainstorm-projection'
import { brainstormState, openStepEntry } from './brainstorm-env.test-fixture'

let sequence = 0
function item(itemId: string, body: AgentJournalRenderItem['body'], revision = 1) {
  sequence += 1
  return { itemId, revision, body, sequence, observedAt: sequence }
}

const doneStep = {
  v: 1 as const,
  kind: 'done' as const,
  stage: 'questions' as const,
  title: 'Done',
  message_md: 'ok'
}

describe('selectBrainstorm', () => {
  it('keeps the newest revision of the state and of each step, and the open step', () => {
    const state = brainstormState()
    const first = openStepEntry("0001", doneStep).body
    const second = openStepEntry('0002', doneStep).body
    const view = selectBrainstorm([
      item('state', { ...state, title: 'old' }, 1),
      item('step-1', first, 1),
      item('step-1', { ...first, state: 'answered' }, 2),
      item('step-2', second, 1),
      item('state', { ...state, title: 'new' }, 2)
    ])
    expect(view.state?.title).toBe('new')
    expect(view.steps.map((entry) => [entry.body.stepId, entry.body.state])).toEqual([
      ['0001', 'answered'],
      ['0002', 'open']
    ])
    expect(view.openStep?.body.stepId).toBe('0002')
  })

  it('never takes an open edit card for the step it interrupts', () => {
    const state = brainstormState()
    const edit = openStepEntry('0003', {
      v: 1,
      kind: 'edit-card',
      stage: 'questions',
      title: 'Change',
      decision_id: 'columns',
      from: 'a',
      to: 'b',
      invalidates: [],
      origin: 'chat'
    }).body
    expect(selectBrainstorm([item('state', state), item('edit', edit)]).openStep).toBeNull()
  })
})

describe('splitSpecSections', () => {
  it('pins comments under the step section with the same title and ignores headings in code', () => {
    const sections = splitSpecSections(
      '# Title\n\nintro\n\n## Conceptual model\nbody\n```\n## not a heading\n```\n\n## Open questions\nmore',
      [{ id: 'model', title: 'conceptual model' }]
    )
    expect(sections.map((section) => section.id)).toEqual(['model', 'open-questions'])
    expect(sections[0]?.body).toContain('## not a heading')
  })
})

describe('mock review documents', () => {
  it('reads the screen inventory and drops ids that are not safe to script', () => {
    expect(
      readMockScreens({
        screens: [{ id: 'results', states: ['default', 'a"b'] }, { id: '"><script>' }]
      })
    ).toEqual([{ id: 'results', title: 'results', states: ['default'], skipped: [] }])
  })

  it('appends the navigation script after the agent markup and never scripts an unsafe id', () => {
    const html = '<main data-screen="results"></main>'
    const document = mockReviewDocument(html, {
      screen: 'results',
      state: 'empty',
      changed: ['export-button', 'x"] {color:red} [data-pin="y']
    })
    expect(document.startsWith(html)).toBe(true)
    expect(document).toContain('[data-pin="export-button"]')
    expect(document).not.toContain('color:red')
    expect(
      mockReviewDocument(html, { screen: '</script>', state: null, changed: [] })
    ).not.toContain('</script><script')
  })
})
