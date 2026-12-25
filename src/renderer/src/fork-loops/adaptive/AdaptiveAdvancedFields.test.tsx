// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdaptiveDraft } from './adaptive-draft-state'
import { AdaptiveAdvancedFields } from './AdaptiveAdvancedFields'

function renderFields(hostHasBudget: boolean): void {
  render(
    <AdaptiveAdvancedFields
      draft={{ ...createAdaptiveDraft(), enabled: true }}
      errors={new Set()}
      update={vi.fn()}
      idPrefix="goal"
      hostHasBudget={hostHasBudget}
      hostComparesResults={false}
      isFolderWorkspace={false}
      tradeoffProblem={null}
      showCost={false}
      recovery={{ hostRestores: false, hostAsksBeforeReset: false, adviceCanReset: true }}
      agentPlan={{
        hostExplores: false,
        hostRotates: false,
        agentTarget: { kind: 'local' },
        main: { agent: 'claude' },
        problem: null
      }}
    />
  )
}

afterEach(cleanup)

it('names every setting this version can not offer with its reason and no control', () => {
  renderFields(false)
  const notes = screen.getAllByRole('note')
  expect(notes.map((note) => note.getAttribute('aria-label'))).toEqual([
    'Keep back for the final check',
    'Exploration level',
    'Other agents this loop may use',
    'Independent critic',
    'Go back to an earlier result',
    'Ask me before a fresh session'
  ])
  for (const note of notes) {
    expect(within(note).queryByRole('textbox')).not.toBeInTheDocument()
    expect(note).toHaveTextContent(/This host/)
  }
})

it('does not ask for a cost where the loop can not measure one', () => {
  renderFields(true)
  expect(screen.getByLabelText('Minutes')).toBeInTheDocument()
  expect(screen.queryByLabelText('Cost (USD)')).not.toBeInTheDocument()
})
