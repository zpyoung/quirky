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
import { mountHook } from '../test-support/mounted-react'
import { phoneCardNames, phoneCardSections } from '../test-support/phone-card-list'
import { INITIAL_MOBILE_VIEW } from '../worktree/workspace-view-settings'
import { useFittedCards } from './use-fitted-cards'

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
