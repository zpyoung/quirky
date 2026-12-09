// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceDictationFeatureTipVisual } from './VoiceDictationFeatureTipVisual'

const prefersReducedMotionMock = vi.hoisted(() => vi.fn(() => false))
const shortcutMock = vi.hoisted(() => vi.fn(() => ({ keys: ['⌘', 'E'], doubleTap: false })))

vi.mock('@/components/feature-wall/feature-wall-modal-helpers', () => ({
  usePrefersReducedMotion: prefersReducedMotionMock
}))

vi.mock('@/hooks/useShortcutLabel', () => ({
  useShortcutKeyDetails: shortcutMock
}))

async function renderVisual(): Promise<{ container: HTMLDivElement; root: Root }> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(<VoiceDictationFeatureTipVisual />))
  return { container, root }
}

describe('VoiceDictationFeatureTipVisual', () => {
  beforeEach(() => {
    prefersReducedMotionMock.mockReturnValue(false)
    shortcutMock.mockReturnValue({ keys: ['⌘', 'E'], doubleTap: false })
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('plays the dictation demo through to the committed phrase and stops cleanly', async () => {
    vi.useFakeTimers()
    const { container, root } = await renderVisual()

    // Each rendered beat schedules the next one in an effect.
    for (let step = 0; step < 100 && vi.getTimerCount() > 0; step++) {
      await act(async () => {
        vi.advanceTimersToNextTimer()
      })
    }
    const prompt = container.querySelector('[data-testid="dictated-prompt"]')
    expect(prompt?.textContent).toBe('The checkout button overlaps the footer on small screens.')
    expect(container.querySelector('[data-testid="feature-tip-dictation-pill"]')).not.toBeNull()
    expect(vi.getTimerCount()).toBe(0)

    await act(async () => root.unmount())
  })

  it('renders the final frame without timers for reduced motion', async () => {
    prefersReducedMotionMock.mockReturnValue(true)
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout')
    const { container, root } = await renderVisual()

    expect(container.textContent).toContain(
      'The checkout button overlaps the footer on small screens.'
    )
    expect(setTimeoutSpy).not.toHaveBeenCalled()

    await act(async () => root.unmount())
  })

  it('does not show a shortcut that the user has unassigned', () => {
    shortcutMock.mockReturnValue({ keys: [], doubleTap: false })

    const html = renderToStaticMarkup(<VoiceDictationFeatureTipVisual />)

    expect(html).not.toContain('Ctrl')
  })
})
