import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../components/AuthFailedBanner', () => ({ AuthFailedBanner: 'AuthFailedBanner' }))
vi.mock('../components/HostDiagnosticsLink', () => ({ HostDiagnosticsLink: 'HostDiagnosticsLink' }))
vi.mock('../components/MobileRepoIcon', () => ({ MobileRepoIcon: 'MobileRepoIcon' }))
vi.mock('../components/MobileSearchField', () => ({ MobileSearchField: 'MobileSearchField' }))
vi.mock('../components/NewWorkspaceFab', () => ({
  NewWorkspaceFab: 'NewWorkspaceFab',
  FAB_SIZE: 56
}))
vi.mock('../components/WorktreeListRow', () => ({ WorktreeListRow: 'WorktreeListRow' }))
vi.mock('../worktree/host-workspace-list-states', () => ({
  HostWorkspaceListStates: 'HostWorkspaceListStates'
}))

import { mountTree } from '../test-support/mounted-react'
import { colors } from '../theme/mobile-theme'
import { HostWorkspaceList } from './host-workspace-list'
import { INITIAL_MOBILE_VIEW } from '../worktree/workspace-view-settings'

// The screen's own suite mocks the list away, so only this renders the banner and its dismiss.
function listWith(fields: {
  actionError: string
  setActionError: (value: string) => void
  tags?: { failure: string; clearFailure: () => void }
}) {
  const controller = {
    actions: { openWorktreeSession: () => {}, openNewWorktreeModal: () => {} },
    activeWorktreeScroll: { sectionListRef: { current: null }, onScrollToIndexFailed: () => {} },
    catalog: { refreshing: false, onRefresh: () => {} },
    client: null,
    tags: { colors: {}, failure: null, ...fields.tags },
    connState: 'connected',
    contentMaxWidth: 600,
    displayWorktrees: [],
    // the sidebar shape renders no floating button
    embedded: true,
    forceReconnectHost: () => {},
    hostCapabilities: [],
    hostId: 'host-1',
    insets: { bottom: 0 },
    isReadOnly: false,
    isWideLayout: false,
    noticeParam: undefined,
    reconnectAttempts: 0,
    routeNotice: '',
    router: { push: () => {} },
    sectionsResult: { rawSections: [], sections: [], repoById: new Map() },
    setDismissedNotice: () => {},
    settings: { activeFilterCount: 0, pendingViewChanges: { pending: [], stale: false } },
    state: {
      actionError: fields.actionError,
      setActionError: fields.setActionError,
      catalogError: null,
      collapsedGroups: new Set(),
      view: { ...INITIAL_MOBILE_VIEW, groupBy: 'none' },
      search: '',
      showSearch: false,
      worktreesLoaded: true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every child below the banner is mocked to a host string here, so what the list reads off the controller is exactly the fields named above.
  return { controller } as unknown as Parameters<typeof HostWorkspaceList>[0]
}

function render(actionError: string, setActionError: (value: string) => void = () => {}) {
  const props = listWith({ actionError, setActionError })
  return mountTree(createElement(HostWorkspaceList, props))
}

function texts(tree: ReactTestRenderer): unknown[] {
  return tree.root
    .findAll((node) => String(node.type) === 'Text')
    .map((node) => node.props.children)
}

function dismiss(tree: ReactTestRenderer): ReactTestInstance {
  const [only, ...rest] = tree.root.findAll(
    (node) =>
      String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'Dismiss notice'
  )
  if (only === undefined || rest.length > 0) {
    throw new Error(`expected one dismiss, found ${rest.length + Number(only !== undefined)}`)
  }
  return only
}

describe('an action that did not happen', () => {
  it('is on screen above the list, in the tone that says it failed', () => {
    const tree = render('Could not delete workspace.')
    expect(texts(tree)).toEqual(['Could not delete workspace.'])
    const banner = tree.root.findAll(
      (node) => String(node.type) === 'View' && Array.isArray(node.props.style)
    )[0]
    expect(banner?.props.style).toContainEqual({ borderBottomColor: colors.statusRed })
  })

  it('is dismissible, because the list and the confirm it re-opens have to stay reachable', () => {
    const cleared: string[] = []
    const tree = render('Could not delete workspace.', (value) => cleared.push(value))
    act(() => {
      dismiss(tree).props.onPress()
    })
    expect(cleared).toEqual([''])
  })

  it('reports a tag edit the host refused after its sheet closed', () => {
    const clearFailure = vi.fn()
    const tags = { failure: 'Backend: That workspace is no longer on its host.', clearFailure }
    const tree = mountTree(
      createElement(HostWorkspaceList, listWith({ actionError: '', setActionError: vi.fn(), tags }))
    )
    expect(texts(tree)).toEqual([tags.failure])
    act(() => dismiss(tree).props.onPress())
    expect(clearFailure).toHaveBeenCalled()
  })

  it('paints nothing at all while there is none', () => {
    expect(texts(render(''))).toEqual([])
  })
})
