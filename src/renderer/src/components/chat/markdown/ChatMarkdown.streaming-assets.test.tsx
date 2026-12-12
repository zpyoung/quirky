// @vitest-environment happy-dom

import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatMarkdown } from './ChatMarkdown'
import type { ChatMarkdownAssets } from './types'

const IMAGE_URL = 'data:image/png;base64,AAAA'

function assetsFor(files: Record<string, { line?: number } | null>): ChatMarkdownAssets {
  return {
    resolveFiles: vi.fn(async (candidates: string[]) =>
      Object.fromEntries(candidates.map((candidate) => [candidate, files[candidate] ?? null]))
    ),
    resolveImages: vi.fn(async (srcs: string[]) =>
      Object.fromEntries(srcs.map((src) => [src, src === 'docs/a.png' ? IMAGE_URL : null]))
    ),
    openFile: vi.fn()
  }
}

function view(props: { text: string; streaming: boolean; assets: ChatMarkdownAssets }) {
  return <ChatMarkdown {...props} onOpenLink={() => undefined} />
}

const chips = (root: HTMLElement) =>
  [...root.querySelectorAll('[data-path-chip]')].map((chip) => chip.getAttribute('data-path'))
const images = (root: HTMLElement) =>
  [...root.querySelectorAll('img')].map((image) => image.getAttribute('src'))

afterEach(cleanup)

describe('ChatMarkdown resolved assets while the message streams', () => {
  const settledText = 'See `src/a.ts` and\n\n![a](docs/a.png)\n'

  it('keeps the resolved chip and image when a late token arrives, and still gates new paths', async () => {
    const assets = assetsFor({ 'src/a.ts': {}, 'src/b.ts': {} })
    const { container, rerender } = render(view({ text: settledText, streaming: false, assets }))
    await waitFor(() => expect(chips(container)).toEqual(['src/a.ts']))
    expect(images(container)).toEqual([IMAGE_URL])
    expect(assets.resolveFiles).toHaveBeenCalledTimes(1)

    const streamed = `${settledText}\nNext in \`src/b.ts\``
    rerender(view({ text: streamed, streaming: true, assets }))
    expect(chips(container)).toEqual(['src/a.ts'])
    expect(images(container)).toEqual([IMAGE_URL])
    expect(assets.resolveFiles).toHaveBeenCalledTimes(1)
    expect(assets.resolveImages).toHaveBeenCalledTimes(1)

    rerender(view({ text: `${streamed} now`, streaming: true, assets }))
    expect(chips(container)).toEqual(['src/a.ts'])
    expect(assets.resolveFiles).toHaveBeenCalledTimes(1)

    rerender(view({ text: `${streamed} now`, streaming: false, assets }))
    await waitFor(() => expect(chips(container)).toEqual(['src/a.ts', 'src/b.ts']))
    expect(assets.resolveFiles).toHaveBeenLastCalledWith(['src/b.ts'])
  })

  it('does not show a path that failed to resolve while streaming', async () => {
    const assets = assetsFor({ 'src/a.ts': {} })
    const text = 'See `src/a.ts` and `src/missing.ts`'
    const { container, rerender } = render(view({ text, streaming: false, assets }))
    await waitFor(() => expect(assets.resolveFiles).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(chips(container)).toEqual(['src/a.ts']))

    rerender(view({ text: `${text} more`, streaming: true, assets }))
    expect(chips(container)).toEqual(['src/a.ts'])
  })

  it('drops every resolved asset when the owner behind the assets is replaced', async () => {
    const owner = assetsFor({ 'src/a.ts': {} })
    const { container, rerender } = render(
      view({ text: settledText, streaming: false, assets: owner })
    )
    await waitFor(() => expect(chips(container)).toEqual(['src/a.ts']))

    const replacement = assetsFor({ 'src/a.ts': {} })
    rerender(view({ text: `${settledText} more`, streaming: true, assets: replacement }))
    expect(chips(container)).toEqual([])
    expect(images(container)).toEqual([])
    expect(replacement.resolveFiles).not.toHaveBeenCalled()
    expect(replacement.resolveImages).not.toHaveBeenCalled()
  })

  it('draws a bare file name in inline code as a chip once it resolves, and keeps it as code otherwise', async () => {
    const assets = assetsFor({ 'logic.md': {} })
    const text = 'Read `logic.md` and `other.md`'
    const { container } = render(view({ text, streaming: false, assets }))
    await waitFor(() => expect(chips(container)).toEqual(['logic.md']))
    expect(assets.resolveFiles).toHaveBeenCalledExactlyOnceWith(['logic.md', 'other.md'])
    expect(container.querySelector('code')?.textContent).toBe('other.md')
  })

  it('shows nothing before a stream has settled for the first time', () => {
    const assets = assetsFor({ 'src/a.ts': {} })
    const { container } = render(view({ text: settledText, streaming: true, assets }))
    expect(chips(container)).toEqual([])
    expect(assets.resolveFiles).not.toHaveBeenCalled()
  })
})
