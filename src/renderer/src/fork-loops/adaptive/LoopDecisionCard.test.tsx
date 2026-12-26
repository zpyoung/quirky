// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pendingRestore } from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopActionAvailability } from '../../../../shared/fork-loops/loop-action-availability'
import type { PendingLoopDecision } from '../../../../shared/fork-loops/loop-owner-decision'
import { LoopDecisionCard, LoopDecisionResult } from './LoopDecisionCard'

const AVAILABLE: LoopActionAvailability = { available: true }

function renderCard(
  approve: LoopActionAvailability = AVAILABLE,
  kind: PendingLoopDecision['kind'] = 'restore'
): ReturnType<typeof vi.fn> {
  const onAnswer = vi.fn()
  render(
    <LoopDecisionCard
      decision={{ ...pendingRestore, kind }}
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
      "This host can't make this change for loops."
    )
    fireEvent.click(button('Keep current work'))
    expect(onAnswer.mock.calls).toEqual([['decline']])
  })

  it('lets a person turn down a reset whose saved files are gone', () => {
    const onAnswer = renderCard({ available: false, reason: 'snapshot-missing' }, 'reset')
    expect(button('Start fresh')).toHaveAccessibleDescription(
      'The saved files for this checkpoint are no longer available.'
    )
    fireEvent.click(button('Start fresh'))
    fireEvent.click(button('Keep this session'))
    expect(onAnswer.mock.calls).toEqual([['decline']])
  })

  it('says that a changed loop no longer needs an answer about its session', () => {
    render(<LoopDecisionResult decision={{ id: 'd', kind: 'reset', state: 'superseded', at: 1 }} />)
    expect(screen.getByRole('status')).toHaveTextContent(
      'The loop changed, so its question about a fresh session no longer applies.'
    )
  })

  it('does not call a reset with an unknown end a restore', () => {
    render(<LoopDecisionResult decision={{ id: 'd', kind: 'reset', state: 'unknown', at: 1 }} />)
    expect(screen.getByRole('status')).toHaveTextContent(
      "Quirky can't confirm whether the approved change finished."
    )
  })
})
