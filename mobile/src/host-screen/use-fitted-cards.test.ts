import { act } from 'react-test-renderer'
import type { LayoutChangeEvent } from 'react-native'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const device = vi.hoisted(() => ({ window: { width: 393, height: 852 } }))

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    useWindowDimensions: () => device.window
  })
)

import { getWorktreeCardDetails } from '../../../src/shared/worktree/card-properties'
import { stubAnimationFrames } from '../test-support/animation-frame-stub'
import { mountHook } from '../test-support/mounted-react'
import { phoneCardNames, phoneCardSections } from '../test-support/phone-card-list'
import { INITIAL_MOBILE_VIEW } from '../worktree/workspace-view-settings'
import { getWorktreeRowIdentity } from '../worktree/worktree-host-row-identity'
import { useFittedCards } from './use-fitted-cards'

let frames: ReturnType<typeof stubAnimationFrames>

type Args = Parameters<typeof useFittedCards>[0]

const RESERVED = 72
const PORTRAIT_LIST = 575 + RESERVED
const LANDSCAPE_LIST = 205 + RESERVED
const TEN_CARDS_FIT = ['w3', 'w0', 'w5', 'w1', 'w4', 'w2']

const layout = (height: number) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the height.
  ({ nativeEvent: { layout: { x: 0, y: 0, width: 393, height } } }) as LayoutChangeEvent

function args(overrides: Partial<Args> = {}): Args {
  return {
    enabled: true,
    sections: phoneCardSections(10),
    view: INITIAL_MOBILE_VIEW,
    details: getWorktreeCardDetails(INITIAL_MOBILE_VIEW.worktreeCardProperties, {
      compactWorktreeCards: false,
      newCardStyle: false
    }),
    searching: false,
    reservedHeight: RESERVED,
    ...overrides
  }
}

const settle = () =>
  act(() => {
    vi.advanceTimersByTime(1000)
  })

function mountList(overrides: Partial<Args> = {}) {
  const hook = mountHook(useFittedCards, args(overrides))
  const listLaidOut = (height: number) => {
    act(() => hook.current.onListLayout(layout(height)))
    settle()
  }
  listLaidOut(PORTRAIT_LIST)
  return {
    hook,
    listLaidOut,
    expanded: () => (hook.current.expanded ? phoneCardNames(hook.current.expanded) : null)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  frames = stubAnimationFrames()
  device.window = { width: 393, height: 852 }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the phone Auto layout', () => {
  it('does nothing while it is off, and fits the known list as soon as it is on', () => {
    const { hook, expanded } = mountList({ enabled: false })
    expect(expanded()).toBeNull()
    hook.rerender(args())
    expect(expanded()).toEqual(TEN_CARDS_FIT)
  })

  it('keeps every card as it is when an agent changes state or another card is selected', () => {
    const { hook, expanded } = mountList()
    expect(expanded()).toEqual(TEN_CARDS_FIT)
    const [section] = phoneCardSections(10)
    const data = section!.data.map((row, index) => ({
      ...row,
      isActive: index === 9,
      status: index === 8 ? ('permission' as const) : ('inactive' as const)
    }))
    hook.rerender(args({ sections: [{ ...section!, data }] }))
    settle()
    expect(expanded()).toEqual(TEN_CARDS_FIT)
  })

  it('takes room from the lowest-priority cards when a workspace arrives', () => {
    const { hook, expanded } = mountList()
    hook.rerender(args({ sections: phoneCardSections(11) }))
    expect(expanded()).toEqual(['w3', 'w0', 'w5', 'w1'])
  })

  it('waits for the finger to lift before a new workspace moves a card', () => {
    const { hook, expanded } = mountList()
    act(() => hook.current.movement.onTouchStart())
    hook.rerender(args({ sections: phoneCardSections(11) }))
    settle()
    expect(expanded()).toEqual(TEN_CARDS_FIT)
    act(() => hook.current.movement.onTouchEnd())
    settle()
    expect(expanded()).toEqual(['w3', 'w0', 'w5', 'w1'])
  })

  it('fits again when the phone turns, and comes back to the same cards', () => {
    const { hook, listLaidOut, expanded } = mountList()
    device.window = { width: 852, height: 393 }
    hook.rerender(args())
    listLaidOut(LANDSCAPE_LIST)
    expect(expanded()).toEqual([])
    device.window = { width: 393, height: 852 }
    hook.rerender(args())
    listLaidOut(PORTRAIT_LIST)
    expect(expanded()).toEqual(TEN_CARDS_FIT)
  })

  it('settles a new workspace on heights drawn late, and a turn comes back to that fit', () => {
    // The built phone page's own sizes at 390 x 844, where the estimates leave one card too many.
    const list = 770
    const { hook, listLaidOut, expanded } = mountList({ enabled: false })
    const show = (count: number) => hook.rerender(args({ sections: phoneCardSections(count) }))
    const rowsLaidOut = (count: number) => {
      act(() => {
        for (const row of phoneCardSections(count)[0]!.data) {
          const key = getWorktreeRowIdentity(row)
          const isExpanded = hook.current.expanded?.has(key) ?? true
          const height = isExpanded ? (row.agents ? 70 : 51) : 38
          hook.current.onRowLayout(key, isExpanded, layout(height))
        }
      })
      settle()
    }
    listLaidOut(list)
    rowsLaidOut(12)
    show(12)
    rowsLaidOut(12)
    expect(expanded()).toHaveLength(10)

    frames.interval = 1000
    show(13)
    expect(expanded()).toHaveLength(8)
    // The first frame, and the heights it reports, come long after the 150 ms pass.
    settle()
    rowsLaidOut(13)
    const settled = ['w3', 'w0', 'w5', 'w1', 'w4', 'w2', 'w6']
    expect(expanded()).toEqual(settled)

    device.window = { width: 844, height: 390 }
    show(13)
    listLaidOut(316)
    rowsLaidOut(13)
    expect(expanded()).toEqual([])
    device.window = { width: 390, height: 844 }
    show(13)
    listLaidOut(list)
    expect(expanded()).toEqual(settled)
  })

  it('collapses cards when the text grows', () => {
    const { hook, expanded } = mountList()
    act(() => hook.current.onTitleProbeLayout(layout(25.5)))
    settle()
    expect(expanded()).toEqual(['w3', 'w0'])
  })

  it('moves nothing when a banner or the search keyboard shortens the list', () => {
    const { hook, listLaidOut, expanded } = mountList()
    listLaidOut(PORTRAIT_LIST - 48)
    expect(expanded()).toEqual(TEN_CARDS_FIT)
    listLaidOut(PORTRAIT_LIST)
    device.window = { width: 393, height: 500 }
    hook.rerender(args({ searching: true }))
    listLaidOut(280)
    // A search that keeps the same rows still fits them to the whole screen.
    hook.rerender(args({ searching: true, view: { ...INITIAL_MOBILE_VIEW, sortBy: 'name' } }))
    settle()
    expect(expanded()).toEqual(TEN_CARDS_FIT)
  })
})
