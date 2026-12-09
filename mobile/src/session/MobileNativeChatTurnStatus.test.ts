import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppStateStatus } from 'react-native'
import type { NativeChatTurnEnding } from '../../../src/shared/native-chat-turn-layout'

const appState = vi.hoisted(() => ({
  current: 'active' as AppStateStatus,
  listeners: new Set<(state: AppStateStatus) => void>()
}))

vi.mock('react-native', async () => {
  const React = await import('react')
  const Text = ({ children, ...props }: { children?: unknown }): unknown =>
    React.createElement('Text', props, children)
  return {
    AppState: {
      get currentState() {
        return appState.current
      },
      addEventListener: (_event: string, listener: (state: AppStateStatus) => void) => {
        appState.listeners.add(listener)
        return {
          remove: () => {
            appState.listeners.delete(listener)
          }
        }
      }
    },
    Pressable: ({ children, ...props }: { children?: unknown }) =>
      React.createElement('Pressable', props, children),
    Text,
    View: ({ children, ...props }: { children?: unknown }) =>
      React.createElement('View', props, children),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 }
  }
})

import { colors } from '../theme/mobile-theme'
import { MobileNativeChatTurnStatus } from './MobileNativeChatTurnStatus'

const ofType = (node: ReactTestInstance, type: string): ReactTestInstance[] =>
  node.findAll((candidate) => candidate.type === type)

const labels = (node: ReactTestInstance): string[] =>
  ofType(node, 'Text').map((text) => String(text.children.join('')))

const textNode = (node: ReactTestInstance): ReactTestInstance => ofType(node, 'Text')[0]

// A component, not a host string: React Native's ElementType has no string members.
function CopyControl(): null {
  return null
}

let renderer: ReactTestRenderer | null = null

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-04T00:00:00Z'))
  appState.current = 'active'
  appState.listeners.clear()
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('MobileNativeChatTurnStatus', () => {
  function changeAppState(state: AppStateStatus) {
    act(() => {
      appState.current = state
      for (const listener of appState.listeners) {
        listener(state)
      }
    })
  }
  function render(props: {
    startedAt: number | null
    workedSeconds?: number | null
    ending: NativeChatTurnEnding
    copy?: ReactNode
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
    expect(labels(tree.root)).toEqual(['Worked for 3m 04s'])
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

  it('draws the copy control the caller hands it beside the status', () => {
    const bare = render({ startedAt: Date.now(), workedSeconds: 5, ending: 'answer' })
    expect(bare.root.findAllByType(CopyControl)).toHaveLength(0)
    act(() => bare.unmount())

    const tree = render({
      startedAt: Date.now(),
      workedSeconds: 5,
      ending: 'answer',
      copy: createElement(CopyControl)
    })
    expect(labels(tree.root)).toEqual(['Worked for 5s'])
    expect(tree.root.findAllByType(CopyControl)).toHaveLength(1)
  })

  it('stops clock callbacks in the background and catches up immediately on resume', () => {
    const tree = render({ startedAt: Date.now(), ending: 'running' })
    act(() => {
      vi.advanceTimersByTime(2_000)
    })
    expect(labels(tree.root)).toEqual(['Working · 2s'])

    changeAppState('background')
    const clockReads = vi.spyOn(Date, 'now')
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(clockReads).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    expect(labels(tree.root)).toEqual(['Working · 2s'])

    changeAppState('active')
    expect(labels(tree.root)).toEqual(['Working · 1m 02s'])
    expect(vi.getTimerCount()).toBe(1)
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(labels(tree.root)).toEqual(['Working · 1m 03s'])
  })

  it('keeps the original pre-stamp epoch through background and settlement transitions', () => {
    const tree = render({ startedAt: null, ending: 'running' })
    act(() => {
      vi.advanceTimersByTime(3_000)
    })
    expect(labels(tree.root)).toEqual(['Working · 3s'])
    changeAppState('background')
    act(() => {
      vi.advanceTimersByTime(10_000)
    })
    act(() =>
      tree.update(
        createElement(MobileNativeChatTurnStatus, {
          startedAt: null,
          workedSeconds: 8,
          ending: 'answer'
        })
      )
    )
    changeAppState('active')
    expect(labels(tree.root)).toEqual(['Worked for 8s'])
    expect(vi.getTimerCount()).toBe(0)

    act(() =>
      tree.update(
        createElement(MobileNativeChatTurnStatus, { startedAt: null, ending: 'running' })
      )
    )
    expect(labels(tree.root)).toEqual(['Working · 13s'])
    expect(vi.getTimerCount()).toBe(1)
    act(() => tree.unmount())
    expect(vi.getTimerCount()).toBe(0)
    expect(appState.listeners.size).toBe(0)
  })

  it('creates no clock while initially backgrounded and uses a supplied start time on resume', () => {
    appState.current = 'background'
    const startedAt = Date.now() - 5_000
    const tree = render({ startedAt, ending: 'running' })
    expect(vi.getTimerCount()).toBe(0)
    act(() => {
      vi.advanceTimersByTime(15_000)
    })
    changeAppState('active')
    expect(labels(tree.root)).toEqual(['Working · 20s'])
    expect(vi.getTimerCount()).toBe(1)
  })
})
