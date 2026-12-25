import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabMove } from '../../../../shared/runtime-types'
import type { dropTabThroughLayoutOwner } from '@/components/tab-group/tab-group-layout-owner-commands'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '@/runtime/local-structured-session-owner'
import {
  clearHostSessionTabIdMappings,
  setHostSessionTabIdMapping
} from '@/runtime/web-session-tabs-sync/tracking-mappings'
import { registerSessionTabIpcBridge } from './session-tab-ipc-bridge'

type Move = { worktreeId: string } & RuntimeMobileSessionTabMove

const mocks = vi.hoisted(() => {
  const held: {
    drop: ReturnType<typeof vi.fn<typeof dropTabThroughLayoutOwner>>
    store: {
      reorderUnifiedTabs: ReturnType<typeof vi.fn>
      dropUnifiedTab: ReturnType<typeof vi.fn>
    }
  } = {
    drop: vi.fn<typeof dropTabThroughLayoutOwner>(),
    store: { reorderUnifiedTabs: vi.fn(), dropUnifiedTab: vi.fn() }
  }
  return held
})
vi.mock('@/components/tab-group/tab-group-layout-owner-commands', () => ({
  dropTabThroughLayoutOwner: mocks.drop
}))
vi.mock('../../store', () => ({ useAppStore: { getState: () => mocks.store } }))

let onMove: (move: Move) => void = () => {}

beforeEach(() => {
  mocks.drop.mockReset()
  mocks.store.reorderUnifiedTabs.mockReset()
  mocks.store.dropUnifiedTab.mockReset()
  vi.stubGlobal('window', {
    api: {
      ui: {
        onCloseSessionTab: () => () => {},
        onSessionTabCloseRequest: () => () => {},
        onMoveSessionTab: (callback: (move: Move) => void) => {
          onMove = callback
          return () => {}
        }
      }
    }
  })
  registerSessionTabIpcBridge([])
})

const WT = 'repo1::/path/wt1'

afterEach(() => clearHostSessionTabIdMappings(LOCAL_STRUCTURED_SESSION_OWNER, WT))

describe('a paired client tab move', () => {
  it('goes to main first, as a tab-bar drop does', () => {
    mocks.drop.mockReturnValue(true)

    onMove({ worktreeId: WT, kind: 'move-to-group', tabId: 't2', targetGroupId: 'g2', index: 0 })
    onMove({
      worktreeId: WT,
      kind: 'split',
      tabId: 't2',
      targetGroupId: 'g1',
      splitDirection: 'right'
    })

    expect(mocks.drop.mock.calls).toEqual([
      [WT, { kind: 'move', tabId: 't2', groupId: 'g2', index: 0 }],
      [WT, { kind: 'split', tabId: 't2', groupId: 'g1', direction: 'right' }]
    ])
    expect(mocks.store.reorderUnifiedTabs).not.toHaveBeenCalled()
    expect(mocks.store.dropUnifiedTab).not.toHaveBeenCalled()
  })

  it('takes a reorder’s whole order, even one that moves tabs other than the named one', () => {
    mocks.drop.mockReturnValue(true)

    onMove({
      worktreeId: WT,
      kind: 'reorder',
      tabId: 'c',
      targetGroupId: 'g1',
      tabOrder: ['b', 'a', 'c']
    })

    // The store's reorder records the order in main as moves (tabs-layout-owner-groups-order).
    expect(mocks.drop).not.toHaveBeenCalled()
    expect(mocks.store.reorderUnifiedTabs).toHaveBeenCalledWith('g1', ['b', 'a', 'c'], {
      projectedMoveTabId: 'c'
    })
  })

  it('moves the tab here as today when main does not own the workspace', () => {
    mocks.drop.mockReturnValue(false)

    onMove({
      worktreeId: WT,
      kind: 'reorder',
      tabId: 't2',
      targetGroupId: 'g1',
      tabOrder: ['t2', 't1']
    })

    expect(mocks.store.reorderUnifiedTabs).toHaveBeenCalledWith('g1', ['t2', 't1'], {
      projectedMoveTabId: 't2'
    })
  })

  it.each([
    { path: 'main', ownedByMain: true },
    { path: 'the window’s own move', ownedByMain: false }
  ])('names a chat by its window tab id through $path', ({ ownedByMain }) => {
    const hostTabId = 'agent-session:s1'
    const windowTabId = 'structured-agent-session-s1'
    setHostSessionTabIdMapping(
      { environmentId: LOCAL_STRUCTURED_SESSION_OWNER, worktreeId: WT, tabId: windowTabId },
      hostTabId
    )
    mocks.drop.mockReturnValue(ownedByMain)

    onMove({
      worktreeId: WT,
      kind: 'move-to-group',
      tabId: hostTabId,
      targetGroupId: 'g2',
      index: 0
    })
    onMove({
      worktreeId: WT,
      kind: 'split',
      tabId: hostTabId,
      targetGroupId: 'g1',
      splitDirection: 'right'
    })

    expect(mocks.drop.mock.calls).toEqual([
      [WT, { kind: 'move', tabId: windowTabId, groupId: 'g2', index: 0 }],
      [WT, { kind: 'split', tabId: windowTabId, groupId: 'g1', direction: 'right' }]
    ])
    expect(mocks.store.dropUnifiedTab.mock.calls).toEqual(
      ownedByMain
        ? []
        : [
            [windowTabId, { groupId: 'g2', index: 0 }],
            [windowTabId, { groupId: 'g1', splitDirection: 'right' }]
          ]
    )
  })
})
