import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatTurnEnding } from '../../../src/shared/native-chat-turn-layout'

vi.mock('react-native', async () => {
  const React = await import('react')
  const Text = ({ children, ...props }: { children?: unknown }): unknown =>
    React.createElement('Text', props, children)
  return {
    Pressable: ({ children, ...props }: { children?: unknown }) =>
      React.createElement('Pressable', props, children),
    Text,
    View: ({ children, ...props }: { children?: unknown }) =>
      React.createElement('View', props, children),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 }
  }
})
const clipboard = vi.hoisted(() => ({
  setStringAsync: vi.fn(() => Promise.resolve(true))
}))
vi.mock('expo-clipboard', () => clipboard)

import { colors } from '../theme/mobile-theme'
import { MobileNativeChatTurnStatus } from './MobileNativeChatTurnStatus'

const ofType = (node: ReactTestInstance, type: string): ReactTestInstance[] =>
  node.findAll((candidate) => candidate.type === type)

const labels = (node: ReactTestInstance): string[] =>
  ofType(node, 'Text').map((text) => String(text.children.join('')))

const textNode = (node: ReactTestInstance): ReactTestInstance => ofType(node, 'Text')[0]

const copyButton = (node: ReactTestInstance): ReactTestInstance => ofType(node, 'Pressable')[0]

let renderer: ReactTestRenderer | null = null

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-04T00:00:00Z'))
  clipboard.setStringAsync.mockClear()
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

describe('MobileNativeChatTurnStatus', () => {
  function render(props: {
    startedAt: number | null
    workedSeconds?: number | null
    ending: NativeChatTurnEnding
    copyText?: string
  }): ReactTestRenderer {
    act(() => {
      renderer = create(createElement(MobileNativeChatTurnStatus, props))
    })
    return renderer!
  }

  it('counts up from the first second while the turn runs, in the live tone', () => {
    const tree = render({ startedAt: Date.now(), ending: 'running' })
    expect(labels(tree.root)).toEqual(['Working · 0s'])
    act(() => {
      vi.advanceTimersByTime(12_000)
    })
    expect(labels(tree.root)).toEqual(['Working · 12s'])
    expect(textNode(tree.root).props.style).toContainEqual({ color: colors.statusAmber })
  })

  it('reads Waiting for you while it counts, and keeps counting', () => {
    const tree = render({ startedAt: Date.now(), ending: 'waiting' })
    act(() => {
      vi.advanceTimersByTime(5_000)
    })
    expect(labels(tree.root)).toEqual(['Waiting for you · 5s'])
  })

  it('settles to the recorded duration, with no toggle and no timer', () => {
    const tree = render({
      startedAt: Date.now(),
      workedSeconds: 184,
      ending: 'answer'
    })
    expect(labels(tree.root)).toEqual(['Worked for 3m 4s'])
    expect(ofType(tree.root, 'Pressable')).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    ['answer', 12, 'Worked for 12s'],
    ['answer', null, 'Done'],
    ['no-reply', 12, 'Worked for 12s · no reply'],
    ['no-reply', null, 'No reply'],
    ['stopped', 12, 'Stopped after 12s'],
    ['stopped', null, 'Stopped'],
    ['interrupted', 12, 'Interrupted after 12s'],
    ['interrupted', null, 'Interrupted'],
    ['failed', 12, 'Failed after 12s'],
    ['failed', null, 'Turn failed']
  ] as const)('words a settled %s turn recorded at %s', (ending, workedSeconds, expected) => {
    const tree = render({ startedAt: Date.now(), workedSeconds, ending })
    expect(labels(tree.root)).toEqual([expected])
  })

  it('draws a failed turn in the failure tone and a stopped one muted', () => {
    const failed = render({ startedAt: Date.now(), workedSeconds: 3, ending: 'failed' })
    expect(textNode(failed.root).props.style).toContainEqual({ color: colors.statusRed })
    act(() => failed.unmount())
    const stopped = render({ startedAt: Date.now(), workedSeconds: 3, ending: 'stopped' })
    const style = textNode(stopped.root).props.style
    expect(style).not.toContainEqual({ color: colors.statusRed })
    expect(style).not.toContainEqual({ color: colors.statusAmber })
  })

  it('offers Copy only where the turn has an answer, and writes that answer', async () => {
    const bare = render({ startedAt: Date.now(), workedSeconds: 5, ending: 'answer' })
    expect(labels(bare.root)).toEqual(['Worked for 5s'])
    act(() => bare.unmount())

    const tree = render({
      startedAt: Date.now(),
      workedSeconds: 5,
      ending: 'answer',
      copyText: 'the answer'
    })
    expect(labels(tree.root)).toEqual(['Worked for 5s', 'Copy'])
    await act(async () => {
      copyButton(tree.root).props.onPress()
    })
    expect(clipboard.setStringAsync).toHaveBeenCalledWith('the answer')
    expect(labels(tree.root)).toEqual(['Worked for 5s', 'Copied'])
  })

  it('leaves the label on Copy when the clipboard refuses the write', async () => {
    clipboard.setStringAsync.mockResolvedValueOnce(false)
    const tree = render({
      startedAt: Date.now(),
      workedSeconds: 5,
      ending: 'answer',
      copyText: 'the answer'
    })
    await act(async () => {
      copyButton(tree.root).props.onPress()
    })
    expect(labels(tree.root)).toEqual(['Worked for 5s', 'Copy'])
  })
})
