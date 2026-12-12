import { createElement, type ReactElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MobileNativeChatVisual } from './MobileNativeChatVisual'

const focus = vi.hoisted(() => vi.fn())
const expandTriggerNodes = vi.hoisted(() => [] as unknown[])
const backHandlers = vi.hoisted(() => new Set<() => boolean>())
const readVisual = vi.hoisted(() =>
  vi.fn((..._args: unknown[]) =>
    Promise.resolve({ kind: 'ready', html: 'chart', revision: 'r1' } as unknown)
  )
)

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
vi.mock('../components/MobileSourceCopyButton', () => ({
  MobileSourceCopyButton: 'MobileSourceCopyButton'
}))
vi.mock('lucide-react-native', () => ({ Maximize2: 'Maximize2', X: 'X' }))
vi.mock('../layout/side-safe-area', () => ({
  useWindowSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('./MobileNativeChatVisualFrame', () => ({
  MobileNativeChatVisualFrame: 'VisualFrame'
}))
// The real hook resolves through this read; counting it proves open/close never re-resolves.
vi.mock('./mobile-native-chat-visual-read', () => ({
  cachedMobileNativeChatVisual: () => null,
  readMobileNativeChatVisual: (source: unknown, file: string) => readVisual(source, file)
}))

let renderer: ReactTestRenderer | null = null

beforeEach(() => {
  readVisual.mockReset()
  readVisual.mockResolvedValue({ kind: 'ready', html: 'chart', revision: 'r1' })
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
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

async function flushReads() {
  await act(async () => {})
  await act(async () => {})
}

// Focus restoration is deferred a macrotask; let it land before asserting on it.
async function flushTimers() {
  // Two macrotasks: the focus timer queued at close, plus any timer it queues in turn.
  for (const _round of [0, 1]) {
    const deferred = Promise.withResolvers()
    setTimeout(() => deferred.resolve(undefined), 0)
    await act(async () => {
      await deferred.promise
    })
  }
}

async function drawVisual() {
  act(() => {
    renderer = create(
      createElement(MobileNativeChatVisual, {
        directive: { file: 'chart.html', title: 'Chart' },
        source: {} as never
      }),
      { createNodeMock }
    )
  })
  await flushReads()
  return renderer!
}

function labelled(tree: ReactTestRenderer, label: string) {
  return tree.root.findAll((node) => node.props.accessibilityLabel === label)
}

// Mocked react-native components are string tags that ReactTestInstance's ElementType omits.
function hostType(node: ReactTestInstance): unknown {
  return node.type
}

function modalOf(tree: ReactTestRenderer) {
  return tree.root.findAll((node) => hostType(node) === 'Modal')[0]
}

function pressBack() {
  // Snapshot: a claimant closing on the press unsubscribes itself mid-iteration.
  for (const handler of Array.from(backHandlers)) {
    if (handler()) {
      return true
    }
  }
  return false
}

it('resolves the visual once and keeps the one frame across open, back, close and reopen', async () => {
  const tree = await drawVisual()
  const frames = () => tree.root.findAll((node) => hostType(node) === 'VisualFrame')
  const expand = () => labelled(tree, 'Open Chart full screen')[0]
  expect(readVisual).toHaveBeenCalledTimes(1)
  expect(readVisual.mock.calls[0][1]).toBe('chart.html')
  expect(frames()).toHaveLength(1)
  expect(frames()[0].props.mode).toBe('inline')
  expect(frames()[0].props.html).toBe('chart')

  act(() => expand().props.onPress())
  const modal = modalOf(tree)
  expect(modal).toBeTruthy()
  expect(frames()).toHaveLength(1)
  expect(frames()[0].props.mode).toBe('inline')
  expect(
    modal.findAll((node) => hostType(node) === 'Text' && node.props.children === 'chart')
  ).not.toHaveLength(0)
  expect(expand().props.accessibilityState.expanded).toBe(true)
  expect(readVisual).toHaveBeenCalledTimes(1)

  // Native back on the sheet closes it and hands focus back to the expand button.
  act(() => modal.props.onRequestClose())
  await flushTimers()
  expect(tree.root.findAll((node) => hostType(node) === 'Modal')).toHaveLength(0)
  expect(focus).toHaveBeenCalledWith(7)
  expect(frames()).toHaveLength(1)
  expect(readVisual).toHaveBeenCalledTimes(1)

  act(() => expand().props.onPress())
  const reopened = modalOf(tree)
  expect(reopened).toBeTruthy()
  expect(frames()).toHaveLength(1)
  const close = reopened.findAll((node) => node.props.accessibilityLabel === 'Close full size')[0]
  act(() => close.props.onPress())
  await flushTimers()
  expect(tree.root.findAll((node) => hostType(node) === 'Modal')).toHaveLength(0)
  expect(expand().props.accessibilityState.expanded).toBe(false)
  expect(focus).toHaveBeenCalledWith(7)
  expect(frames()).toHaveLength(1)
  expect(readVisual).toHaveBeenCalledTimes(1)
})

it('claims native back only while full screen and releases it on close', async () => {
  const tree = await drawVisual()
  const expand = () => labelled(tree, 'Open Chart full screen')[0]
  expect(backHandlers.size).toBe(0)
  expect(pressBack()).toBe(false)

  act(() => expand().props.onPress())
  expect(modalOf(tree)).toBeTruthy()
  expect(backHandlers.size).toBe(1)
  let handled = false
  act(() => {
    handled = pressBack()
  })
  expect(handled).toBe(true)
  expect(tree.root.findAll((node) => hostType(node) === 'Modal')).toHaveLength(0)
  expect(labelled(tree, 'Open Chart full screen')[0].props.accessibilityState.expanded).toBe(false)
  await flushTimers()
  expect(focus).toHaveBeenCalledWith(7)
  expect(backHandlers.size).toBe(0)
  expect(tree.root.findAll((node) => hostType(node) === 'VisualFrame')).toHaveLength(1)
})

it('offers no frame or full-size view when the host refuses the visual', async () => {
  readVisual.mockResolvedValue({ kind: 'refused' })
  const tree = await drawVisual()
  expect(labelled(tree, 'Visualization unavailable')).not.toHaveLength(0)
  expect(labelled(tree, 'Open Chart full screen')).toHaveLength(0)
  expect(tree.root.findAll((node) => hostType(node) === 'VisualFrame')).toHaveLength(0)
  expect(tree.root.findAll((node) => hostType(node) === 'Modal')).toHaveLength(0)
})

it('offers no frame or full-size view while the visual is still loading', async () => {
  const pending = Promise.withResolvers()
  readVisual.mockImplementation(() => pending.promise)
  act(() => {
    renderer = create(
      createElement(MobileNativeChatVisual, {
        directive: { file: 'chart.html', title: 'Chart' },
        source: {} as never
      }),
      { createNodeMock }
    )
  })
  const tree = renderer!
  expect(tree.root.findAll((node) => hostType(node) === 'ActivityIndicator')).not.toHaveLength(0)
  expect(labelled(tree, 'Open Chart full screen')).toHaveLength(0)
  expect(tree.root.findAll((node) => hostType(node) === 'VisualFrame')).toHaveLength(0)
})
