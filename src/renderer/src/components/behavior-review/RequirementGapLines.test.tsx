// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import {
  BehaviorReviewStateSchema,
  type RequirementResults
} from '../../../../shared/behavior-review/behavior-review'
import { readyWithRequirements } from './behavior-review.test-fixture'
import { RequirementGapLines } from './RequirementGapLines'

afterEach(cleanup)

const READING: RequirementResults = { state: 'reading', text: '' }

it('keeps an open list with its focus while the results are read again', () => {
  const state = BehaviorReviewStateSchema.parse(readyWithRequirements())
  const requirements = state.state === 'ready' ? state.requirements! : READING
  const { rerender } = render(<RequirementGapLines results={requirements} />)
  const toggle = screen.getByRole('button', { name: /^Requirements/ })
  toggle.focus()
  fireEvent.click(toggle)
  expect(screen.getByText(/^R4 /)).toBeInTheDocument()

  rerender(<RequirementGapLines results={READING} />)
  expect(screen.queryByText(/^R4 /)).toBeNull()
  expect(screen.getByText('Requirement results are still being read.')).toBeInTheDocument()
  expect(toggle).toHaveFocus()

  rerender(<RequirementGapLines results={requirements} />)
  expect(screen.getByText(/^R4 /)).toBeInTheDocument()
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
})

it('offers no list before there was one', () => {
  render(<RequirementGapLines results={READING} />)
  expect(screen.queryByRole('button')).toBeNull()
})
