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

function trackedAssets() {
  const resolveFiles = vi.fn<ChatMarkdownAssets['resolveFiles']>(async (candidates) =>
    Object.fromEntries(candidates.map((candidate) => [candidate, {}]))
  )
  const resolveChips = vi.fn<NonNullable<ChatMarkdownAssets['resolveChips']>>(async () => ({
    'issue:QRK-38': true,
    'issue:QRK-39': true
  }))
  const resolveImages = vi.fn<ChatMarkdownAssets['resolveImages']>(async (srcs) =>
    Object.fromEntries(srcs.map((src) => [src, `resolved/${src}`]))
  )
  const assets: ChatMarkdownAssets = {
    resolveFiles,
    resolveImages,
    openFile: () => {},
    resolveChips,
    openChip: () => {}
  }
  return { assets, resolveFiles, resolveChips, resolveImages }
}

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

  it('keeps resolved files, chips and images while streaming resumes, and resolves new candidates only once settled', async () => {
    const { assets, resolveFiles, resolveChips, resolveImages } = trackedAssets()
    const firstText = 'See `src/a.ts:100`, `logic.md:12:3` and QRK-38 ![diagram](images/pic.png).'
    const resumedText = `${firstText} Now \`src/b.ts:200\`, QRK-39 and ![other](images/other.png).`
    const view = (text: string, streaming: boolean) => (
      <ChatMarkdown text={text} streaming={streaming} onOpenLink={() => {}} assets={assets} />
    )
    const { rerender } = render(view(firstText, true))
    expect(resolveFiles).not.toHaveBeenCalled()
    expect(resolveChips).not.toHaveBeenCalled()
    expect(resolveImages).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'src/a.ts:100' })).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'diagram' })).not.toBeInTheDocument()

    rerender(view(firstText, false))
    expect(await screen.findByRole('button', { name: 'src/a.ts:100' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'logic.md:12:3' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'QRK-38' })).toBeInTheDocument()
    expect(await screen.findByRole('img', { name: 'diagram' })).toHaveAttribute(
      'src',
      'resolved/images/pic.png'
    )
    expect(resolveFiles).toHaveBeenCalledTimes(1)
    expect(resolveFiles).toHaveBeenCalledWith(['src/a.ts:100', 'logic.md:12:3'])
    expect(resolveChips).toHaveBeenCalledTimes(1)
    expect(resolveChips).toHaveBeenCalledWith([{ kind: 'issue', key: 'QRK-38' }])
    expect(resolveImages).toHaveBeenCalledTimes(1)
    expect(resolveImages).toHaveBeenCalledWith(['images/pic.png'])

    rerender(view(firstText, true))
    expect(screen.getByRole('button', { name: 'src/a.ts:100' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'logic.md:12:3' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'QRK-38' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'diagram' })).toBeInTheDocument()
    expect(resolveFiles).toHaveBeenCalledTimes(1)
    expect(resolveChips).toHaveBeenCalledTimes(1)
    expect(resolveImages).toHaveBeenCalledTimes(1)

    rerender(view(resumedText, true))
    expect(screen.getByRole('button', { name: 'src/a.ts:100' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'logic.md:12:3' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'QRK-38' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'diagram' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'src/b.ts:200' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'QRK-39' })).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'other' })).not.toBeInTheDocument()
    expect(resolveFiles).toHaveBeenCalledTimes(1)
    expect(resolveChips).toHaveBeenCalledTimes(1)
    expect(resolveImages).toHaveBeenCalledTimes(1)

    rerender(view(resumedText, false))
    expect(await screen.findByRole('button', { name: 'src/b.ts:200' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'QRK-39' })).toBeInTheDocument()
    expect(await screen.findByRole('img', { name: 'other' })).toHaveAttribute(
      'src',
      'resolved/images/other.png'
    )
    expect(screen.getByRole('button', { name: 'src/a.ts:100' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'logic.md:12:3' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'QRK-38' })).toBeInTheDocument()
    expect(resolveFiles).toHaveBeenCalledTimes(2)
    expect(resolveFiles).toHaveBeenLastCalledWith(['src/b.ts:200'])
    expect(resolveChips).toHaveBeenCalledTimes(2)
    expect(resolveChips).toHaveBeenLastCalledWith([{ kind: 'issue', key: 'QRK-39' }])
    expect(resolveImages).toHaveBeenCalledTimes(2)
    expect(resolveImages).toHaveBeenLastCalledWith(['images/other.png'])
  })

  it('keeps a late answer for a previous assets instance out of a new one', async () => {
    let answerFirst: (value: Record<string, { line?: number } | null>) => void = () => {}
    const firstLookup = new Promise<Record<string, { line?: number } | null>>((resolve) => {
      answerFirst = resolve
    })
    const firstResolveFiles = vi.fn<ChatMarkdownAssets['resolveFiles']>(() => firstLookup)
    const firstAssets: ChatMarkdownAssets = {
      resolveFiles: firstResolveFiles,
      resolveImages: async () => ({}),
      openFile: () => {}
    }
    const secondResolveFiles = vi.fn<ChatMarkdownAssets['resolveFiles']>(async (candidates) =>
      Object.fromEntries(candidates.map((candidate) => [candidate, null]))
    )
    const secondAssets: ChatMarkdownAssets = {
      resolveFiles: secondResolveFiles,
      resolveImages: async () => ({}),
      openFile: () => {}
    }
    const text = 'See `src/a.ts:100`.'
    const view = (assets: ChatMarkdownAssets) => (
      <ChatMarkdown text={text} onOpenLink={() => {}} assets={assets} />
    )
    const { rerender } = render(view(firstAssets))
    await vi.waitFor(() => expect(firstResolveFiles).toHaveBeenCalledTimes(1))

    rerender(view(secondAssets))
    await vi.waitFor(() => expect(secondResolveFiles).toHaveBeenCalledWith(['src/a.ts:100']))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByRole('button', { name: 'src/a.ts:100' })).not.toBeInTheDocument()

    await act(async () => {
      answerFirst({ 'src/a.ts:100': {} })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByRole('button', { name: 'src/a.ts:100' })).not.toBeInTheDocument()
    expect(secondResolveFiles).toHaveBeenCalledTimes(1)
  })

  it('drops the previous assets instance resolutions when assets change while streaming', async () => {
    const first = trackedAssets()
    const second = trackedAssets()
    const text = 'See `src/a.ts:100`.'
    const view = (assets: ChatMarkdownAssets, streaming: boolean) => (
      <ChatMarkdown text={text} streaming={streaming} onOpenLink={() => {}} assets={assets} />
    )
    const { rerender } = render(view(first.assets, false))
    expect(await screen.findByRole('button', { name: 'src/a.ts:100' })).toBeInTheDocument()

    rerender(view(second.assets, true))
    expect(screen.queryByRole('button', { name: 'src/a.ts:100' })).not.toBeInTheDocument()
    expect(second.resolveFiles).not.toHaveBeenCalled()

    rerender(view(second.assets, false))
    expect(await screen.findByRole('button', { name: 'src/a.ts:100' })).toBeInTheDocument()
    expect(second.resolveFiles).toHaveBeenCalledWith(['src/a.ts:100'])
  })
})
