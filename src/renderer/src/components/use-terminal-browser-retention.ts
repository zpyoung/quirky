import { useEffect } from 'react'
import type { BrowserGuestIdentity } from '../../../shared/browser-guest-discard-protection'
import { useAppStore } from '../store'
import { onBrowserGuestPaintRetentionChange } from './browser-pane/host-guest/browser-guest-paint-retention'
import {
  browserPageVetoesGuestEviction,
  browserTabsVetoGuestEviction
} from './browser-pane/host-guest/browser-guest-eviction-veto'
import { installBrowserGuestPageRetention } from './browser-pane/host-guest/browser-guest-page-retention'
import {
  selectBrowserGuestEvictionWorktreeIds,
  touchBrowserGuestWorktreeRecency,
  worktreeBrowserGuestPageIds,
  worktreeHoldsLiveBrowserGuests
} from './browser-pane/host-guest/browser-guest-worktree-retention'
import { installBrowserPageDownloadActivityTracking } from './browser-pane/navigate/browser-page-download-activity'
import {
  destroyPersistentWebview,
  hasLiveBrowserGuest,
  webviewRegistry
} from './browser-pane/host-guest/webview-registry'
import { destroyWorktreeBrowserGuests } from '../store/slices/browser-webview-cleanup'
import type { TerminalParkingFoundation } from './use-terminal-parking-foundation'

function readWorktreeGuestIdentities(worktreeId: string): BrowserGuestIdentity[] {
  const state = useAppStore.getState()
  return worktreeBrowserGuestPageIds(
    state.browserTabsByWorktree[worktreeId] ?? [],
    state.browserPagesByWorkspace
  ).flatMap((browserPageId) => {
    try {
      const webContentsId = webviewRegistry.get(browserPageId)?.getWebContentsId()
      return webContentsId === undefined ? [] : [{ browserPageId, webContentsId }]
    } catch {
      // A detached guest holds no page state.
      return []
    }
  })
}

function sameGuestIdentities(
  before: readonly BrowserGuestIdentity[],
  after: readonly BrowserGuestIdentity[]
): boolean {
  return (
    before.length === after.length &&
    before.every(
      (guest, index) =>
        guest.browserPageId === after[index].browserPageId &&
        guest.webContentsId === after[index].webContentsId
    )
  )
}

export function useTerminalBrowserRetention(controller: TerminalParkingFoundation): void {
  const {
    browserGuestRetentionBudgetEnabled,
    browserGuestRetentionRevision,
    browserGuestWorktreeRecencyRef,
    mountedWorktreeIdsRef,
    renderedActiveWorktreeId,
    setBrowserGuestRetentionRevision,
    workspaceSurfaceIds,
    workspaceSurfaceIdSet
  } = controller

  useEffect(() => {
    const invalidateRetention = (): void => {
      setBrowserGuestRetentionRevision((revision) => revision + 1)
    }
    const removeDownloadTracking = installBrowserPageDownloadActivityTracking(invalidateRetention)
    const removePaintRetentionTracking = onBrowserGuestPaintRetentionChange(invalidateRetention)
    return () => {
      removeDownloadTracking()
      removePaintRetentionTracking()
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the controller setter preserves its original stable identity.
  }, [])

  // Memory Saver: main times each hidden page and asks its pane to free the guest.
  useEffect(
    () =>
      installBrowserGuestPageRetention({
        isBlocked: (pageId) =>
          browserPageVetoesGuestEviction(pageId) ||
          Boolean(useAppStore.getState().browserAudiblePageIds[pageId]),
        discard: (pageId) => {
          void destroyPersistentWebview(pageId)
        }
      }),
    []
  )

  useEffect(() => {
    if (!renderedActiveWorktreeId) {
      return
    }
    const recency = browserGuestWorktreeRecencyRef.current
    touchBrowserGuestWorktreeRecency(recency, renderedActiveWorktreeId)
    for (let index = recency.length - 1; index >= 0; index--) {
      if (!workspaceSurfaceIdSet.has(recency[index])) {
        recency.splice(index, 1)
      }
    }
    if (!browserGuestRetentionBudgetEnabled) {
      return
    }
    const recencyIds = new Set(recency)
    const orderedWorktreeIds = [
      ...recency,
      ...workspaceSurfaceIds.filter((id) => !recencyIds.has(id))
    ]
    const selectEvictedWorktreeIds = (): string[] => {
      const state = useAppStore.getState()
      return selectBrowserGuestEvictionWorktreeIds({
        orderedWorktreeIds,
        activeWorktreeId: renderedActiveWorktreeId,
        isRetained: (worktreeId) => mountedWorktreeIdsRef.current.has(worktreeId),
        holdsLiveGuests: (worktreeId) =>
          worktreeHoldsLiveBrowserGuests(
            state.browserTabsByWorktree[worktreeId] ?? [],
            state.browserPagesByWorkspace,
            hasLiveBrowserGuest
          ),
        // Why a shared veto: destroying a guest must respect every paint-retention signal (including
        // remote viewers) as well as active downloads, matching the overlay's mount predicate.
        isEvictable: (worktreeId) =>
          !browserTabsVetoGuestEviction(state.browserTabsByWorktree[worktreeId] ?? [])
      })
    }
    const checkedGuests = new Map(
      selectEvictedWorktreeIds().map((worktreeId) => [
        worktreeId,
        readWorktreeGuestIdentities(worktreeId)
      ])
    )
    if (checkedGuests.size === 0) {
      return
    }
    let superseded = false
    const evictUnprotectedWorktrees = async (): Promise<void> => {
      const protectedPageIds = new Set(
        await window.api.browser.listEvictionProtectedGuests([...checkedGuests.values()].flat())
      )
      if (superseded) {
        return
      }
      // Tabs, guests and vetoes can change while main answers, so only what is still due goes.
      for (const worktreeId of selectEvictedWorktreeIds()) {
        const guests = checkedGuests.get(worktreeId)
        if (
          !guests ||
          guests.some((guest) => protectedPageIds.has(guest.browserPageId)) ||
          !sameGuestIdentities(guests, readWorktreeGuestIdentities(worktreeId))
        ) {
          continue
        }
        const state = useAppStore.getState()
        destroyWorktreeBrowserGuests(
          state.browserTabsByWorktree,
          state.browserPagesByWorkspace,
          worktreeId
        )
      }
    }
    // Without main's answer the pages stay; the next switch asks again.
    void evictUnprotectedWorktrees().catch(() => {})
    return () => {
      superseded = true
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- controller refs preserve their original stable identities.
  }, [
    renderedActiveWorktreeId,
    workspaceSurfaceIds,
    browserGuestRetentionBudgetEnabled,
    browserGuestRetentionRevision
  ])
}
