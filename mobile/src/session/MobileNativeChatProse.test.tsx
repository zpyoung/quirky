// The overlay's scoped chip assets reach each assistant prose leaf, an explicit leaf prop
// wins over them, and without either the mention stays plain text (QRK-695).

import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileMarkdownChipAssets } from '../components/mobile-markdown-chip-targets'
import { MobileMarkdown } from '../components/MobileMarkdown'
import { MobileNativeChatChipAssetsContext, Prose } from './MobileNativeChatProse'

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

describe('Prose chip assets from context (QRK-695)', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    useMobileMarkdownChips.mockClear()
  })

  function renderProse(props: {
    contextAssets?: MobileMarkdownChipAssets | null
    chipAssets?: MobileMarkdownChipAssets
    userMessage?: boolean
  }): ReactTestRenderer {
    const prose = createElement(Prose, {
      block: { type: 'text', text: 'see QRK-1' } as const,
      text: 'see QRK-1',
      fontScale: 1,
      ...(props.userMessage ? { userMessage: true } : {}),
      ...(props.chipAssets ? { chipAssets: props.chipAssets } : {})
    })
    act(() => {
      renderer = create(
        createElement(
          MobileNativeChatChipAssetsContext.Provider,
          { value: props.contextAssets ?? null },
          prose
        )
      )
    })
    return renderer!
  }

  function markdownChips(): unknown {
    return renderer!.root.findByType(MobileMarkdown).props.chips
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
})
