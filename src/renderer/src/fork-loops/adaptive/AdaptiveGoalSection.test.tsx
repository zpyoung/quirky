// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import { TooltipProvider } from '@/components/ui/tooltip'
import { adaptiveConfigFromDraft } from './adaptive-config-from-draft'
import { createAdaptiveDraft, type AdaptiveDraft } from './adaptive-draft-state'
import { AdaptiveGoalSection } from './AdaptiveGoalSection'

const built = vi.fn<(adaptive: AdaptiveLoopConfig | null) => void>()

function GoalForm({ hostJudgesRubrics }: { hostJudgesRubrics: boolean }): React.JSX.Element {
  const [draft, setDraft] = useState<AdaptiveDraft>({ ...createAdaptiveDraft(), enabled: true })
  const build = adaptiveConfigFromDraft(draft, { isQueue: false, stored: {} })
  const adaptive = 'errors' in build ? null : build.adaptive
  built(adaptive)
  return (
    <TooltipProvider>
      <AdaptiveGoalSection
        draft={draft}
        errors={'errors' in build ? build.errors : new Set()}
        update={(patch) => setDraft({ ...draft, ...patch })}
        idPrefix="goal"
        isQueue={false}
        adaptive={adaptive}
        caps={{ maxIterations: 10 }}
        hostJudgesRubrics={hostJudgesRubrics}
        rubricProblem={null}
      />
    </TooltipProvider>
  )
}

const type = (label: string, value: string): void => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

afterEach(() => {
  cleanup()
  built.mockReset()
})

describe('AdaptiveGoalSection', () => {
  it('builds a complete goal and previews exactly the commands that will run', () => {
    render(<GoalForm hostJudgesRubrics />)
    expect(built).toHaveBeenLastCalledWith(null)

    type('Required checks', 'pnpm test\npnpm lint')
    type('Constraints', 'pnpm typecheck')

    expect(built).toHaveBeenLastCalledWith(
      expect.objectContaining({
        objective: expect.objectContaining({
          signals: [
            expect.objectContaining({ id: 'check-1', required: true }),
            expect.objectContaining({ id: 'check-2', required: true })
          ]
        }),
        constraints: [expect.objectContaining({ id: 'constraint-1' })]
      })
    )
    expect(screen.getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual(
      expect.arrayContaining([
        'Runs pnpm test, after each iteration. Must pass.',
        'Runs pnpm lint, after each iteration. Must pass.',
        'Must also hold: pnpm typecheck'
      ])
    )
  })

  it('needs a number for each measured goal and says so beside the field', () => {
    render(<GoalForm hostJudgesRubrics />)
    fireEvent.click(screen.getByRole('radio', { name: 'Improve' }))
    type('Command that prints the number', 'node bench.mjs')
    type('Unit', 'ms')
    type('Smallest change that counts', '0')
    expect(screen.getByText('Enter a number above 0.')).toBeInTheDocument()
    type('Smallest change that counts', '5')
    expect(built).toHaveBeenLastCalledWith(
      expect.objectContaining({ objective: expect.objectContaining({ minimumChange: 5 }) })
    )

    fireEvent.click(screen.getByRole('radio', { name: 'Maintain' }))
    expect(screen.getByText('Enter a lower limit, an upper limit or both.')).toBeInTheDocument()
    type('Healthy to', '200')
    expect(built).toHaveBeenLastCalledWith(
      expect.objectContaining({
        objective: expect.objectContaining({ kind: 'maintain', healthy: { max: 200 } })
      })
    )
  })

  it('explains a host that can not judge a rubric instead of hiding the setting', () => {
    render(<GoalForm hostJudgesRubrics={false} />)
    expect(screen.getByRole('note', { name: 'Rubric' })).toHaveTextContent(
      "This host's Quirky version can't judge a rubric. Update Quirky on the host."
    )
  })
})
