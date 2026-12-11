// @vitest-environment happy-dom

import { act, type ComponentProps, type MouseEvent } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CommentMarkdown from './CommentMarkdown'

// These fixtures exercise prose, links and images without rendering diagrams.
const mocks = vi.hoisted(() => ({
  mermaid: vi.fn(() => {
    throw new Error('These fixtures must not render Mermaid diagrams')
  })
}))

vi.mock('./CommentMermaidBlock', () => ({ default: mocks.mermaid }))

const attachmentUrl =
  'https://github.com/user-attachments/assets/ce11040a-fb66-4289-927f-547b16dfc488'
const assetId = 'ce11040a-fb66-4289-927f-547b16dfc488'
const signedUrl = `https://private-user-images.githubusercontent.com/12/34-${assetId}.png?jwt=fixture.payload.signature`

let root: Root | null = null
let container: HTMLDivElement | null = null

function renderCommentMarkdown(
  content: string,
  options: Pick<
    ComponentProps<typeof CommentMarkdown>,
    'attachmentImageUrls' | 'onLinkClick' | 'variant'
  > = {}
): HTMLDivElement {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(<CommentMarkdown variant="document" content={content} {...options} />)
  })
  return container
}

describe('CommentMarkdown GitHub attachment images', () => {
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(() => {
    if (root) {
      act(() => root?.unmount())
    }
    document.body.replaceChildren()
    root = null
    container = null
    expect(mocks.mermaid).not.toHaveBeenCalled()
    mocks.mermaid.mockClear()
  })

  it('renders GitHub user attachment document images as openable links', () => {
    const mounted = renderCommentMarkdown(`![Private issue screenshot](${attachmentUrl})`)

    const link = mounted.querySelector<HTMLAnchorElement>(`a[href="${attachmentUrl}"]`)
    const image = link?.querySelector<HTMLImageElement>('img')

    expect(link).not.toBeNull()
    expect(link?.className).toContain('inline-block')
    expect(image?.src).toBe(attachmentUrl)
    expect(image?.alt).toBe('Private issue screenshot')
  })

  it('falls back to a text link when a GitHub user attachment image cannot load', () => {
    const mounted = renderCommentMarkdown(`![Private issue screenshot](${attachmentUrl})`)
    const image = mounted.querySelector<HTMLImageElement>(`img[src="${attachmentUrl}"]`)

    expect(image).not.toBeNull()
    act(() => {
      image?.dispatchEvent(new window.Event('error'))
    })

    expect(mounted.querySelector(`img[src="${attachmentUrl}"]`)).toBeNull()
    const fallback = mounted.querySelector<HTMLAnchorElement>(`a[href="${attachmentUrl}"]`)
    expect(fallback?.textContent).toBe('Private issue screenshot')
    expect(fallback?.className).toContain('underline')
  })

  it.each(['document', 'compact'] as const)(
    'loads an owner-provided signed asset but keeps the canonical link in %s reviews',
    (variant) => {
      const mounted = renderCommentMarkdown(`![Private screenshot](${attachmentUrl})`, {
        attachmentImageUrls: { [assetId]: signedUrl },
        variant
      })
      const image = mounted.querySelector('img')
      expect(image?.getAttribute('src')).toBe(signedUrl)
      expect(image?.getAttribute('referrerpolicy')).toBe('no-referrer')
      expect(image?.closest('a')?.getAttribute('href')).toBe(attachmentUrl)
      act(() => {
        image?.dispatchEvent(new window.Event('error'))
      })
      expect(mounted.querySelector('a')?.getAttribute('href')).toBe(attachmentUrl)
      expect(mounted.querySelector('img')).toBeNull()
    }
  )

  it('keeps the canonical attachment link without auto-fetching it in compact reviews', () => {
    const mounted = renderCommentMarkdown(`![Private screenshot](${attachmentUrl})`, {
      variant: 'compact'
    })
    expect(mounted.querySelector('img')).toBeNull()
    expect(mounted.querySelector('a')?.getAttribute('href')).toBe(attachmentUrl)
  })

  it('keeps a linked image and its fallback inside the one authored link', () => {
    const mounted = renderCommentMarkdown(
      `[![Screenshot](${attachmentUrl})](https://example.com/task)`,
      { attachmentImageUrls: { [assetId]: signedUrl } }
    )
    expect(mounted.querySelectorAll('a')).toHaveLength(1)
    const image = mounted.querySelector('img')
    expect(image?.getAttribute('src')).toBe(signedUrl)
    act(() => {
      image?.dispatchEvent(new window.Event('error'))
    })
    expect(mounted.querySelectorAll('a')).toHaveLength(1)
    expect(mounted.querySelector('a')?.getAttribute('href')).toBe('https://example.com/task')
    expect(mounted.querySelector('a')?.textContent).toBe('Screenshot')
  })

  it('routes a failed document image through the comment link handler', () => {
    const open = vi.fn((event: MouseEvent<HTMLElement>) => event.preventDefault())
    const imageUrl = 'https://example.com/image.png'
    const mounted = renderCommentMarkdown(`![Screenshot](${imageUrl})`, { onLinkClick: open })
    act(() => {
      mounted.querySelector('img')?.dispatchEvent(new window.Event('error'))
    })
    act(() => {
      mounted.querySelector('a')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    expect(open).toHaveBeenCalledExactlyOnceWith(expect.anything(), imageUrl)
  })
})
