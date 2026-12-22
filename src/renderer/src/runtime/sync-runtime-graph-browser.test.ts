import { describe, expect, it } from 'vitest'
import { buildMobileSessionTabSnapshots } from './sync-runtime-graph/mobile-session-snapshots'
import {
  getRuntimeMobileSessionSyncKey,
  runtimeMobileSessionSyncKeysEqual
} from './sync-runtime-graph/sync-key'
import {
  browserPage,
  browserWorkspace,
  makeGraphState,
  tabGroup,
  unifiedTab
} from './sync-runtime-graph-test-harness'

function exampleWorkspace(title = 'Example', extra: object = {}) {
  return browserWorkspace('browser-1', 'https://example.com', title, {
    canGoBack: true,
    ...extra
  })
}

describe('browser mobile session sync', () => {
  it.each([{ sessionProfileId: 'isolated-login' }, { sessionPartition: 'persist:changed-login' }])(
    'invalidates profile-only changes (%o)',
    (profileChange) => {
      const workspace = { ...exampleWorkspace(), sessionProfileId: null }
      const base = makeGraphState({ browserTabsByWorktree: { 'wt-1': [workspace] } })
      const initialKey = getRuntimeMobileSessionSyncKey(base)
      const initialSnapshot = buildMobileSessionTabSnapshots(base)[0]
      const changed = {
        ...base,
        browserTabsByWorktree: { 'wt-1': [{ ...workspace, ...profileChange }] }
      }

      expect(
        runtimeMobileSessionSyncKeysEqual(
          initialKey,
          getRuntimeMobileSessionSyncKey(changed, base, initialKey)
        )
      ).toBe(false)
      const updatedSnapshot = buildMobileSessionTabSnapshots(changed)[0]
      if (profileChange.sessionProfileId) {
        expect(updatedSnapshot).not.toBe(initialSnapshot)
      } else {
        expect(updatedSnapshot).toBe(initialSnapshot)
      }
      expect(updatedSnapshot?.tabs[0]).toMatchObject({
        browserProfileId: profileChange.sessionProfileId ?? 'default'
      })
      expect(buildMobileSessionTabSnapshots(changed)[0]).toBe(updatedSnapshot)
    }
  )

  it('changes when browser tab page state changes', () => {
    const base = makeGraphState({
      browserTabsByWorktree: {
        'wt-1': [exampleWorkspace()]
      }
    })
    const changed = getRuntimeMobileSessionSyncKey(
      makeGraphState({
        ...base,
        browserTabsByWorktree: {
          'wt-1': [exampleWorkspace('Changed')]
        }
      })
    )

    expect(runtimeMobileSessionSyncKeysEqual(getRuntimeMobileSessionSyncKey(base), changed)).toBe(
      false
    )
  })

  it('withdraws local profile authority when the active page becomes a remote mirror', () => {
    const workspace = { ...exampleWorkspace(), sessionProfileId: 'local-login' }
    const page = {
      ...workspace,
      id: 'page-1',
      workspaceId: workspace.id,
      browserRuntimeEnvironmentId: null
    }
    const base = makeGraphState({
      browserTabsByWorktree: { 'wt-1': [workspace] },
      browserPagesByWorkspace: { [workspace.id]: [page] }
    })
    const initialKey = getRuntimeMobileSessionSyncKey(base)
    expect(buildMobileSessionTabSnapshots(base)[0]?.tabs[0]).toMatchObject({
      browserProfileId: 'local-login'
    })
    const changed = {
      ...base,
      browserPagesByWorkspace: {
        [workspace.id]: [{ ...page, browserRuntimeEnvironmentId: 'remote-host' }]
      }
    }

    expect(
      runtimeMobileSessionSyncKeysEqual(
        initialKey,
        getRuntimeMobileSessionSyncKey(changed, base, initialKey)
      )
    ).toBe(false)
    const row = buildMobileSessionTabSnapshots(changed)[0]?.tabs[0]
    expect(row?.type === 'browser' && row.browserProfileId).toBeUndefined()
  })

  it('publishes browser tabs with active page metadata', () => {
    const state = makeGraphState({
      activeGroupIdByWorktree: { 'wt-1': 'group-1' },
      groupsByWorktree: { 'wt-1': [tabGroup('group-1', 'unified-browser-1')] },
      unifiedTabsByWorktree: {
        'wt-1': [unifiedTab('unified-browser-1', 'browser', 'browser-1', 'Browser')]
      },
      browserTabsByWorktree: { 'wt-1': [exampleWorkspace()] },
      browserPagesByWorkspace: {
        'browser-1': [
          browserPage('browser-1', 'https://example.com/path', 'Example Page', { canGoBack: true })
        ]
      },
      browserCertificateFailuresByPageId: {
        'page-1': {
          challengeId: 'challenge-1',
          browserPageId: 'page-1',
          errorCode: -202,
          error: 'ERR_CERT_AUTHORITY_INVALID',
          origin: 'https://localhost:3443',
          displayHost: 'localhost:3443',
          canProceed: true,
          observedAt: 123
        }
      }
    })

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs).toMatchObject([
      {
        type: 'browser',
        id: 'unified-browser-1',
        browserWorkspaceId: 'browser-1',
        browserPageId: 'page-1',
        title: 'Example Page',
        url: 'https://example.com/path',
        canGoBack: true,
        certificateFailure: {
          challengeId: 'challenge-1',
          browserPageId: 'page-1'
        },
        isActive: true
      }
    ])
  })

  it('does not resurrect a stale workspace failure after the active page clears it', () => {
    const staleError = {
      code: -202,
      description: 'ERR_CERT_AUTHORITY_INVALID',
      validatedUrl: 'https://localhost:3443/'
    }
    const workspace = { ...exampleWorkspace(), loadError: staleError }
    const activePage = {
      ...workspace,
      id: 'page-1',
      workspaceId: workspace.id,
      loadError: null
    }
    const state = makeGraphState({
      activeBrowserTabIdByWorktree: { 'wt-1': workspace.id },
      browserTabsByWorktree: { 'wt-1': [workspace] },
      browserPagesByWorkspace: { [workspace.id]: [activePage] }
    })

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs[0]).toMatchObject({
      type: 'browser',
      loadError: null
    })
  })

  it('publishes fallback browser tabs by workspace id when no unified tab exists', () => {
    const state = makeGraphState({
      activeBrowserTabIdByWorktree: { 'wt-1': 'browser-1' },
      browserTabsByWorktree: { 'wt-1': [exampleWorkspace()] }
    })

    expect(buildMobileSessionTabSnapshots(state)[0]?.tabs).toMatchObject([
      {
        type: 'browser',
        id: 'browser-1',
        browserWorkspaceId: 'browser-1',
        title: 'Example',
        isActive: true
      }
    ])
  })
})
