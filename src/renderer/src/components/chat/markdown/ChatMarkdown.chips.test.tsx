// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatMarkdown } from './ChatMarkdown'
import type { ChatMarkdownAssets } from './types'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('ChatMarkdown chips', () => {
  it('asks again about a chip whose lookup went unanswered, and draws it once it resolves', async () => {
    vi.useFakeTimers()
    const resolveChips = vi
      .fn<NonNullable<ChatMarkdownAssets['resolveChips']>>()
      .mockResolvedValueOnce({})
      .mockResolvedValue({ 'issue:QRK-38': true })
    const assets: ChatMarkdownAssets = {
      resolveFiles: async () => ({}),
      resolveImages: async () => ({}),
      openFile: () => {},
      resolveChips,
      openChip: () => {}
    }
    render(<ChatMarkdown text="See QRK-38 next." onOpenLink={() => {}} assets={assets} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(resolveChips).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'QRK-38' })).not.toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(resolveChips).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'QRK-38' })).toBeInTheDocument()
  })
})
