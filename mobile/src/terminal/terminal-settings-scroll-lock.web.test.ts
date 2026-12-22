// @vitest-environment happy-dom
import type { RefObject } from 'react'
import { describe, expect, it } from 'vitest'
import type { ScrollView } from 'react-native'
import { setTerminalSettingsScrollEnabled } from './terminal-settings-scroll-lock'
import { setTerminalSettingsScrollEnabled as setTerminalSettingsScrollEnabledOnWeb } from './terminal-settings-scroll-lock.web'
import { mountReactNativeWeb } from './terminal-react-native-web-mount.test-fixture'

/** A ref holding whatever the platform hands back, which on RN Web is the DOM node. */
const refTo = (node: unknown): RefObject<ScrollView | null> => ({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the point of these cases is that a DOM node is what the native signature receives on RN Web, which is the mismatch this sibling exists for.
  current: node as ScrollView | null
})

describe('the native scroll-lock write against an RN Web ref', () => {
  it('throws, because a DOM node has no setNativeProps', () => {
    expect(() =>
      setTerminalSettingsScrollEnabled(refTo(document.createElement('div')), false)
    ).toThrow(/setNativeProps is not a function/)
  })

  it('writes nothing at all when the view has not mounted', () => {
    expect(() => setTerminalSettingsScrollEnabled(refTo(null), false)).not.toThrow()
  })
})

describe('the web sibling', () => {
  it('locks the scroll with overflow, which stops a wheel as well as a touch drag', () => {
    const node = document.createElement('div')

    setTerminalSettingsScrollEnabledOnWeb(refTo(node), false)

    expect(node.style.overflowY).toBe('hidden')
  })

  it('tolerates a view that has unmounted between the gesture and the write', () => {
    expect(() => setTerminalSettingsScrollEnabledOnWeb(refTo(null), true)).not.toThrow()
  })

  it('leaves a node that is not an element alone', () => {
    expect(() => setTerminalSettingsScrollEnabledOnWeb(refTo({}), false)).not.toThrow()
  })
})

// RN Web styles the scroller's overflow from a class, so only a real one shows that clearing the
// inline value hands it back.
describe('against a real react-native-web ScrollView', () => {
  async function renderScroller() {
    const { ref, unmount } = await mountReactNativeWeb('ScrollView')
    const node = ref.current
    if (!(node instanceof HTMLElement)) {
      throw new Error('react-native-web put no element in the ScrollView ref')
    }
    return { node, unmount }
  }

  it('is handed the DOM node itself, which is why the native write cannot land', async () => {
    const { node, unmount } = await renderScroller()
    try {
      expect(node.tagName).toBe('DIV')
      // `in` walks the prototype chain, so RN Web has no such method to inherit either.
      expect('setNativeProps' in node).toBe(false)
    } finally {
      await unmount()
    }
  })

  it('locks and then hands the scroller back to the class RN Web styles it with', async () => {
    const { node, unmount } = await renderScroller()
    try {
      expect(node.getAttribute('style')).toBeNull()
      expect(node.className).toContain('overflowY')

      setTerminalSettingsScrollEnabledOnWeb(refTo(node), false)
      expect(node.style.overflowY).toBe('hidden')

      setTerminalSettingsScrollEnabledOnWeb(refTo(node), true)
      expect(node.style.overflowY).toBe('')
      expect(node.className).toContain('overflowY')
    } finally {
      await unmount()
    }
  })
})
