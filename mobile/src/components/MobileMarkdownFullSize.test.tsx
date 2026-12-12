import { createElement, type ReactElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MobileMarkdown } from './MobileMarkdown'
import { MobileMarkdownFullSize } from './MobileMarkdownFullSize'
import type { MarkdownExpandableRender } from './mobile-markdown-blocks'
import { MobileNativeChatVisual } from '../session/MobileNativeChatVisual'
import type { MobileNativeChatVisualSource } from '../session/mobile-native-chat-visual-read'

const focus = vi.hoisted(() => vi.fn())
const expandTriggerNodes = vi.hoisted(() => [] as unknown[])
const backHandlers = vi.hoisted(() => new Set<() => boolean>())

vi.mock('react-native', () => ({
  AccessibilityInfo: { setAccessibilityFocus: focus },
  ActivityIndicator: 'ActivityIndicator',
  BackHandler: {
    addEventListener: (_event: string, handler: () => boolean) => {
      backHandlers.add(handler)
      return {
        remove: () => {
          backHandlers.delete(handler)
        }
      }
    }
  },
  Linking: { openURL: () => Promise.resolve() },
  Modal: 'Modal',
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  findNodeHandle: (node: unknown) => (expandTriggerNodes.includes(node) ? 7 : null)
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('./MobileSourceCopyButton', () => ({ MobileSourceCopyButton: 'MobileSourceCopyButton' }))
vi.mock('./pr-sidebar/MermaidDiagram', () => ({ MermaidDiagram: 'MermaidDiagram' }))
vi.mock('lucide-react-native', () => ({ Maximize2: 'Maximize2', X: 'X' }))
vi.mock('../layout/side-safe-area', () => ({
  useWindowSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('../session/MobileNativeChatVisualFrame', () => ({
  MobileNativeChatVisualFrame: 'VisualFrame'
}))
vi.mock('../session/use-mobile-native-chat-visual', () => ({
  useMobileNativeChatVisual: () => ({
    state: { kind: 'ready', html: 'chart', revision: 'r1' },
    retry: () => {}
  })
}))

const CODE = `const wide = '${'x'.repeat(140)}'`

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
  focus.mockClear()
  backHandlers.clear()
  expandTriggerNodes.length = 0
})

type LabelledProps = { accessibilityLabel?: unknown }

/** ReactElement props default to unknown; check the props object before reading the label from it. */
function isLabelledProps(props: unknown): props is LabelledProps {
  return typeof props === 'object' && props !== null && 'accessibilityLabel' in props
}

/** Host refs are null by default under this renderer; only the expand trigger needs a node findNodeHandle resolves. */
function createNodeMock(element: ReactElement) {
  const { props } = element
  if (element.type !== 'Pressable' || !isLabelledProps(props)) {
    return null
  }
  const label: unknown = props.accessibilityLabel
  if (typeof label !== 'string' || !label.startsWith('Open ')) {
    return null
  }
  const node = {}
  expandTriggerNodes.push(node)
  return node
}

const renderFullSize: MarkdownExpandableRender = (args) => (
  <MobileMarkdownFullSize
    title={args.title}
    copyText={args.copyText}
    expandLabel={args.expandLabel}
    keepMounted={args.keepMounted}
    renderFull={args.renderFull}
  >
    {args.children}
  </MobileMarkdownFullSize>
)

function draw(expandable: boolean): ReactTestRenderer {
  act(() => {
    renderer = create(
      createElement(MobileMarkdown, {
        content: `\`\`\`ts\n${CODE}\n\`\`\``,
        ...(expandable ? { renderExpandable: renderFullSize } : {})
      }),
      { createNodeMock }
    )
  })
  return renderer!
}

function drawContent(content: string, expandable: boolean): ReactTestRenderer {
  act(() => {
    renderer = create(
      createElement(MobileMarkdown, {
        content,
        ...(expandable ? { renderExpandable: renderFullSize } : {})
      }),
      { createNodeMock }
    )
  })
  return renderer!
}

const expandButton = (tree: ReactTestRenderer) =>
  tree.root.findAll((node) => node.props.accessibilityLabel === 'Open full size')

const labelled = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAll((node) => node.props.accessibilityLabel === label)

// The real useBackClaim subscription: only a claimant answers, and it answers true.
function pressBack() {
  // Snapshot: a claimant closing on the press unsubscribes itself mid-iteration.
  for (const handler of Array.from(backHandlers)) {
    if (handler()) {
      return true
    }
  }
  return false
}

function modalOf(tree: ReactTestRenderer) {
  return tree.root.findAll((node) => String(node.type) === 'Modal')[0]
}

it('opens a chat code block full size with its copy action, and back returns focus to the button', () => {
  vi.useFakeTimers()
  const tree = draw(true)
  const button = expandButton(tree)[0]
  act(() => button.props.onPress())

  const modal = modalOf(tree)
  const copy = modal.findAll((node) => String(node.type) === 'MobileSourceCopyButton')[0]
  expect(copy.props.text).toBe(CODE)
  // the inline block stays mounted beside the full-size copy
  const codeLines = tree.root.findAll(
    (node) => String(node.type) === 'Text' && node.props.children === CODE
  )
  expect(codeLines).toHaveLength(2)
  // the native sheet owns the back key itself; no page-level claim is registered
  expect(backHandlers.size).toBe(0)

  act(() => modal.props.onRequestClose())
  act(() => {
    vi.runAllTimers()
  })
  expect(tree.root.findAll((node) => String(node.type) === 'Modal')).toHaveLength(0)
  expect(focus).toHaveBeenCalledWith(7)
})

it('closes the code sheet from its Close full size button and returns focus', () => {
  vi.useFakeTimers()
  const tree = draw(true)
  act(() => expandButton(tree)[0].props.onPress())

  const modal = modalOf(tree)
  const close = modal.findAll((node) => node.props.accessibilityLabel === 'Close full size')[0]
  expect(close).toBeTruthy()
  act(() => close.props.onPress())
  act(() => {
    vi.runAllTimers()
  })

  expect(tree.root.findAll((node) => String(node.type) === 'Modal')).toHaveLength(0)
  expect(focus).toHaveBeenCalledWith(7)
  // only the inline block remains
  expect(
    tree.root.findAll((node) => String(node.type) === 'Text' && node.props.children === CODE)
  ).toHaveLength(1)
})

it('offers no full-size view outside chat replies', () => {
  expect(expandButton(draw(false))).toHaveLength(0)
})

const MERMAID = '```mermaid\ngraph TD\nA-->B\n```'
const MERMAID_SOURCE = 'graph TD\nA-->B'

function mermaidExpand(tree: ReactTestRenderer) {
  return labelled(tree, 'Open mermaid diagram full size')[0]
}

it('presents a chat mermaid diagram full size in a sheet without mounting a second diagram', () => {
  vi.useFakeTimers()
  const tree = drawContent(MERMAID, true)
  const diagrams = () => tree.root.findAll((node) => String(node.type) === 'MermaidDiagram')
  expect(diagrams()).toHaveLength(1)
  // the wrapper owns expansion in chat, so the diagram's own expand API stays off
  expect(diagrams()[0].props.expandable).toBe(false)
  expect(backHandlers.size).toBe(0)
  act(() => mermaidExpand(tree).props.onPress())

  // still the one inline diagram; the native sheet draws its source, not a second WebView
  expect(diagrams()).toHaveLength(1)
  expect(diagrams()[0].props.source).toBe(MERMAID_SOURCE)
  const modal = modalOf(tree)
  expect(modal).toBeTruthy()
  expect(
    modal.findAll((node) => String(node.type) === 'Text' && node.props.children === MERMAID_SOURCE)
  ).not.toHaveLength(0)
  expect(mermaidExpand(tree).props.accessibilityState.expanded).toBe(true)
  const copy = modal.findAll((node) => String(node.type) === 'MobileSourceCopyButton')[0]
  expect(copy.props.text).toBe(MERMAID_SOURCE)
  const close = modal.findAll((node) => node.props.accessibilityLabel === 'Close full size')[0]
  act(() => close.props.onPress())
  act(() => {
    vi.runAllTimers()
  })
  expect(tree.root.findAll((node) => String(node.type) === 'Modal')).toHaveLength(0)
  expect(diagrams()).toHaveLength(1)
  expect(mermaidExpand(tree).props.accessibilityState.expanded).toBe(false)
  expect(focus).toHaveBeenCalledWith(7)
})

it('native back closes the mermaid sheet and returns focus to its expand button', () => {
  vi.useFakeTimers()
  const tree = drawContent(MERMAID, true)
  expect(pressBack()).toBe(false)
  act(() => mermaidExpand(tree).props.onPress())
  expect(modalOf(tree)).toBeTruthy()

  let handled = false
  act(() => {
    handled = pressBack()
  })
  act(() => {
    vi.runAllTimers()
  })
  expect(handled).toBe(true)
  expect(tree.root.findAll((node) => String(node.type) === 'Modal')).toHaveLength(0)
  expect(tree.root.findAll((node) => String(node.type) === 'MermaidDiagram')).toHaveLength(1)
  expect(mermaidExpand(tree).props.accessibilityState.expanded).toBe(false)
  expect(focus).toHaveBeenCalledWith(7)
  expect(backHandlers.size).toBe(0)
})

it('offers no full-size view for a mermaid diagram outside chat replies', () => {
  const tree = drawContent(MERMAID, false)
  expect(labelled(tree, 'Open mermaid diagram full size')).toHaveLength(0)
  expect(tree.root.findAll((node) => String(node.type) === 'MermaidDiagram')).toHaveLength(1)
})

const visualSource: MobileNativeChatVisualSource = {
  client: {
    sendRequest: vi.fn(),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  },
  sessionId: 'session-1'
}

it('presents an inline visual full size in a sheet instead of mounting a second frame', () => {
  vi.useFakeTimers()
  act(() => {
    renderer = create(
      createElement(MobileNativeChatVisual, {
        directive: { file: 'chart.html', title: 'Chart' },
        source: visualSource
      }),
      { createNodeMock }
    )
  })
  const tree = renderer!
  const frames = () => tree.root.findAll((node) => String(node.type) === 'VisualFrame')
  const expand = () => labelled(tree, 'Open Chart full screen')[0]
  expect(frames()).toHaveLength(1)
  expect(frames()[0].props.mode).toBe('inline')
  act(() => expand().props.onPress())

  // the one frame stays inline untouched; the native sheet shows the source, no second session
  expect(frames()).toHaveLength(1)
  expect(frames()[0].props.mode).toBe('inline')
  expect(frames()[0].props.html).toBe('chart')
  const modal = modalOf(tree)
  expect(modal).toBeTruthy()
  expect(
    modal.findAll((node) => String(node.type) === 'Text' && node.props.children === 'chart')
  ).not.toHaveLength(0)
  expect(expand().props.accessibilityState.expanded).toBe(true)
  const close = modal.findAll((node) => node.props.accessibilityLabel === 'Close full size')[0]
  act(() => close.props.onPress())
  act(() => {
    vi.runAllTimers()
  })
  expect(tree.root.findAll((node) => String(node.type) === 'Modal')).toHaveLength(0)
  expect(frames()).toHaveLength(1)
  expect(frames()[0].props.mode).toBe('inline')
  expect(expand().props.accessibilityState.expanded).toBe(false)
  expect(focus).toHaveBeenCalledWith(7)
})
