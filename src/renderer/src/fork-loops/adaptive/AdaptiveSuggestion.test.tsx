// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { maintainObjective } from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import { AdaptiveSuggestion } from './AdaptiveSuggestion'

afterEach(cleanup)

it('shows every suggested setting, not only commands, before anything is applied', async () => {
  const onUse = vi.fn(() => [])
  render(
    <AdaptiveSuggestion
      canAsk
      onUse={onUse}
      onAsk={async () => ({
        ok: true,
        adaptive: { version: 1, evidenceScope: 'loop', objective: maintainObjective },
        caps: {},
        notSuggested: []
      })}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Suggest from prompt' }))
  expect(await screen.findByText('Runs node latency.mjs every 60 minutes.')).toBeInTheDocument()
  expect(screen.getByText(/^Healthy is at most 200 ms\./)).toBeInTheDocument()
  expect(screen.getByText(/^Maintain: /)).toBeInTheDocument()
  expect(onUse).not.toHaveBeenCalled()
})
