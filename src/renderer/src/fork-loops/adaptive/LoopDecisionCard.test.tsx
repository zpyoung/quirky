// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pendingRestore } from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopActionAvailability } from '../../../../shared/fork-loops/loop-action-availability'
import { LoopDecisionCard } from './LoopDecisionCard'

const AVAILABLE: LoopActionAvailability = { available: true }

function renderCard(approve: LoopActionAvailability = AVAILABLE): ReturnType<typeof vi.fn> {
  const onAnswer = vi.fn()
  render(
    <LoopDecisionCard
      decision={pendingRestore}
      approve={approve}
      decline={AVAILABLE}
      sending={false}
      onAnswer={onAnswer}
    />
  )
  return onAnswer
}

const button = (name: string): HTMLElement => screen.getByRole('button', { name })

afterEach(cleanup)

describe('LoopDecisionCard', () => {
  it('names what is removed and what can not be undone before either answer', () => {
    renderCard()
    expect(screen.getByText('Will restore 1 file · Will remove 1 file')).toBeInTheDocument()
    expect(screen.getByText("Can't undo: Sent messages")).toBeInTheDocument()
    expect(screen.getByText('src/parser-cache.ts')).not.toBeVisible()
    fireEvent.click(button('Show files'))
    expect(screen.getByText('src/parser-cache.ts')).toBeVisible()
  })

  it('answers nothing on its own and does not take focus', () => {
    const onAnswer = renderCard()
    expect(document.body).toHaveFocus()
    expect(onAnswer).not.toHaveBeenCalled()
    fireEvent.click(button('Restore files'))
    expect(onAnswer.mock.calls).toEqual([['approve']])
  })

  it('keeps declining possible when the host can not make the change', () => {
    const onAnswer = renderCard({ available: false, reason: 'recovery-unsupported' })
    expect(button('Restore files')).toBeDisabled()
    expect(button('Restore files')).toHaveAccessibleDescription(
      "This host can't restore files for loops."
    )
    fireEvent.click(button('Keep current work'))
    expect(onAnswer.mock.calls).toEqual([['decline']])
  })
})
