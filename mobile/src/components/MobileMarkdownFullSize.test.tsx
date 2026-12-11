import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileMarkdown } from './MobileMarkdown'

const focus = vi.hoisted(() => vi.fn())

vi.mock('react-native', () => ({
  AccessibilityInfo: { setAccessibilityFocus: focus },
  Linking: { openURL: () => Promise.resolve() },
  Modal: 'Modal',
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  findNodeHandle: () => 7
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('./MobileSourceCopyButton', () => ({ MobileSourceCopyButton: 'MobileSourceCopyButton' }))
vi.mock('./pr-sidebar/MermaidDiagram', () => ({ MermaidDiagram: 'MermaidDiagram' }))

const CODE = `const wide = '${'x'.repeat(140)}'`

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

function draw(expandable: boolean): ReactTestRenderer {
  act(() => {
    renderer = create(
      createElement(MobileMarkdown, { content: `\`\`\`ts\n${CODE}\n\`\`\``, expandable })
    )
  })
  return renderer!
}

const expandButton = (tree: ReactTestRenderer) =>
  tree.root.findAll((node) => node.props.accessibilityLabel === 'Open full size')

it('opens a chat code block full size with its copy action, and back returns focus to the button', () => {
  vi.useFakeTimers()
  const tree = draw(true)
  const [button] = expandButton(tree)
  act(() => button!.props.onPress())

  const [modal] = tree.root.findAll((node) => String(node.type) === 'Modal')
  const [copy] = modal!.findAll((node) => String(node.type) === 'MobileSourceCopyButton')
  expect(copy!.props.text).toBe(CODE)
  // the inline block stays mounted beside the full-size copy
  const codeLines = tree.root.findAll(
    (node) => String(node.type) === 'Text' && node.props.children === CODE
  )
  expect(codeLines).toHaveLength(2)

  act(() => modal!.props.onRequestClose())
  act(() => {
    vi.runAllTimers()
  })
  expect(tree.root.findAll((node) => String(node.type) === 'Modal')).toHaveLength(0)
  expect(focus).toHaveBeenCalledWith(7)
})

it('offers no full-size view outside chat replies', () => {
  expect(expandButton(draw(false))).toHaveLength(0)
})
