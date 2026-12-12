// The overlay's scoped chip assets reach each assistant prose leaf, an explicit leaf prop
// wins over them, and without either the mention stays plain text (QRK-695). The overlay's
// scoped full-size renderer reaches assistant prose the same way, so rows never import the
// sheet leaf themselves.

import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileMarkdownChipAssets } from '../components/mobile-markdown-chip-targets'
import { MobileMarkdown } from '../components/MobileMarkdown'
import { MobileNativeChatChipAssetsContext, Prose } from './MobileNativeChatProse'
import type { MarkdownExpandableRender } from '../components/mobile-markdown-blocks'
import { MobileNativeChatExpandableContext } from './mobile-native-chat-visual-context'

const useMobileMarkdownChips = vi.hoisted(() =>
  vi.fn((source: string, chipAssets: unknown, enabled: boolean) =>
    chipAssets === undefined || chipAssets === null
      ? undefined
      : { source, assets: chipAssets, enabled }
  )
)

vi.mock('react-native', () => ({
  Image: 'Image',
  Platform: {
    OS: 'ios',
    select: (values: { ios?: unknown; default?: unknown }) => values.ios ?? values.default
  },
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('../components/MobileMarkdown', () => ({ MobileMarkdown: 'MobileMarkdown' }))
vi.mock('../components/mobile-markdown-chip-targets', () => ({ useMobileMarkdownChips }))
vi.mock('../components/mobile-markdown-inline', () => ({
  withoutPendingClaimMarkerTail: (text: string) => text
}))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => undefined }))

function chipAssets(): MobileMarkdownChipAssets {
  return { resolveChips: async () => ({}), openChip: () => {} }
}

describe('Prose scoped assets from context (QRK-695)', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    useMobileMarkdownChips.mockClear()
  })

  function renderProse(props: {
    contextAssets?: MobileMarkdownChipAssets | null
    chipAssets?: MobileMarkdownChipAssets
    contextRenderExpandable?: MarkdownExpandableRender | null
    renderExpandable?: MarkdownExpandableRender
    userMessage?: boolean
  }): ReactTestRenderer {
    const prose = createElement(Prose, {
      block: { type: 'text', text: 'see QRK-1' } as const,
      text: 'see QRK-1',
      fontScale: 1,
      ...(props.userMessage ? { userMessage: true } : {}),
      ...(props.chipAssets ? { chipAssets: props.chipAssets } : {}),
      ...(props.renderExpandable ? { renderExpandable: props.renderExpandable } : {})
    })
    act(() => {
      renderer = create(
        createElement(
          MobileNativeChatChipAssetsContext.Provider,
          { value: props.contextAssets ?? null },
          createElement(
            MobileNativeChatExpandableContext.Provider,
            { value: props.contextRenderExpandable ?? null },
            prose
          )
        )
      )
    })
    return renderer!
  }

  function markdownChips(): unknown {
    return renderer!.root.findByType(MobileMarkdown).props.chips
  }

  function isMarkdownExpandableRender(value: unknown): value is MarkdownExpandableRender {
    return typeof value === 'function'
  }

  function markdownRenderExpandable(): MarkdownExpandableRender | undefined {
    const value: unknown = renderer!.root.findByType(MobileMarkdown).props.renderExpandable
    return isMarkdownExpandableRender(value) ? value : undefined
  }

  it('resolves assistant mentions through the scoped assets', () => {
    const scoped = chipAssets()
    renderProse({ contextAssets: scoped })
    expect(useMobileMarkdownChips).toHaveBeenCalledWith('see QRK-1', scoped, true)
    expect(markdownChips()).toEqual({ source: 'see QRK-1', assets: scoped, enabled: true })
  })

  it('prefers an explicit chipAssets prop over the scoped assets', () => {
    const scoped = chipAssets()
    const explicit = chipAssets()
    renderProse({ contextAssets: scoped, chipAssets: explicit })
    expect(useMobileMarkdownChips).toHaveBeenCalledWith('see QRK-1', explicit, true)
    expect(markdownChips()).toEqual({ source: 'see QRK-1', assets: explicit, enabled: true })
  })

  it('draws no chips without assets anywhere', () => {
    renderProse({})
    expect(useMobileMarkdownChips).toHaveBeenCalledWith('see QRK-1', undefined, true)
    expect(markdownChips()).toBeUndefined()
  })

  it('never resolves chips for the person own prose', () => {
    const scoped = chipAssets()
    renderProse({ contextAssets: scoped, userMessage: true })
    expect(useMobileMarkdownChips).toHaveBeenCalledWith('see QRK-1', scoped, false)
  })

  it('passes the scoped expandable renderer to assistant prose', () => {
    const scoped: MarkdownExpandableRender = () => null
    renderProse({ contextRenderExpandable: scoped })
    expect(markdownRenderExpandable()).toBe(scoped)
  })

  it('prefers an explicit expandable renderer over the scoped one', () => {
    const scoped: MarkdownExpandableRender = () => null
    const explicit: MarkdownExpandableRender = () => null
    renderProse({ contextRenderExpandable: scoped, renderExpandable: explicit })
    expect(markdownRenderExpandable()).toBe(explicit)
  })

  it('passes no expandable renderer without a provider', () => {
    renderProse({})
    expect(markdownRenderExpandable()).toBeUndefined()
  })

  it('never expands the person own prose', () => {
    const scoped: MarkdownExpandableRender = () => null
    renderProse({ contextRenderExpandable: scoped, userMessage: true })
    expect(markdownRenderExpandable()).toBeUndefined()
  })

  it('renders a real expandable block through the scoped renderer', () => {
    const code = "const wide = 'x'"
    const scoped: MarkdownExpandableRender = (args) =>
      createElement(
        'ExpandableBlock',
        { title: args.title, copyText: args.copyText, expandLabel: args.expandLabel },
        args.children
      )
    renderProse({ contextRenderExpandable: scoped })
    const expandable = markdownRenderExpandable()
    expect(expandable).toBe(scoped)
    let blockRenderer: ReactTestRenderer | null = null
    act(() => {
      blockRenderer = create(
        createElement(
          'Holder',
          null,
          expandable!({
            title: 'ts',
            copyText: code,
            renderFull: () => createElement('FullCode', null, code),
            children: createElement('CodeBlock', null, code)
          })
        )
      )
    })
    const drawn = blockRenderer!.root.findAll((node) => String(node.type) === 'ExpandableBlock')[0]
    expect(drawn.props.title).toBe('ts')
    expect(drawn.props.copyText).toBe(code)
    const codeBlock = blockRenderer!.root.findAll((node) => String(node.type) === 'CodeBlock')[0]
    expect(codeBlock.props.children).toBe(code)
    act(() => blockRenderer!.unmount())
  })
})
