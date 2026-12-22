// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'

const saveAskDraftOnHost = vi.hoisted(() => vi.fn(() => Promise.resolve()))

vi.mock('./needs-you-client', () => ({
  answerAskOnHost: vi.fn(),
  cancelAskOnHost: vi.fn(),
  saveAskDraftOnHost
}))

import { NeedsYouAskCard } from './NeedsYouAskCard'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('NeedsYouAskCard', () => {
  it('saves a half-typed answer to the asking host, even when the card closes first', () => {
    vi.useFakeTimers()
    const host = { hostKey: 'runtime:box', environmentId: 'box' }
    const view = render(
      <NeedsYouAskCard
        // SAFETY: the card reads only the entry's host.
        entry={{ host } as unknown as NeedsYouEntry}
        model={{
          askId: 'ask-1',
          status: 'registered',
          spec: { questions: [{ id: 'q1', type: 'text', question: 'Which branch?' }] },
          partial: {}
        }}
        onOutcome={vi.fn()}
      />
    )

    fireEvent.change(screen.getByRole('textbox', { name: 'Which branch?' }), {
      target: { value: 'release/1.4' }
    })
    view.unmount()

    expect(saveAskDraftOnHost).toHaveBeenCalledWith(host, 'ask-1', {
      q1: expect.objectContaining({ draft: 'release/1.4' })
    })
  })
})
