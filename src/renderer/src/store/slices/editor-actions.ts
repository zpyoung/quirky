import type {
  LocalModuleActionLease,
  LocalModuleLifecycle
} from '../../../../shared/local-modules/lifecycle'
import type { ActiveRightSidebarTab } from '../../../../shared/ui-chrome-types'
import type { EditorSet } from './editor/types/editor-set-get'
import { defaultFileSearchState } from './editor/search/file-search-state'

/** Installed collaborators; the search revision counter lives behind them so it never forks. */
export type EditorActionOwner = {
  set: EditorSet
  nextSearchRevision: () => number
}

type SearchPayload = { query?: string | null; includePattern?: string | null }

type Actions = {
  setRightSidebarTab: (
    owner: EditorActionOwner,
    lease: LocalModuleActionLease,
    tab: ActiveRightSidebarTab
  ) => void
  showRightSidebarFiles: (owner: EditorActionOwner, lease: LocalModuleActionLease) => void
  showRightSidebarSearch: (
    owner: EditorActionOwner,
    lease: LocalModuleActionLease,
    payload?: SearchPayload
  ) => void
}

const actions: Actions = {
  setRightSidebarTab: (owner, _lease, tab) =>
    owner.set((s) => ({
      rightSidebarTab: tab,
      rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
      ...(tab === 'explorer' ? { rightSidebarExplorerView: 'files' as const } : {})
    })),

  showRightSidebarFiles: (owner) =>
    owner.set((s) => {
      const id = s.activeWorktreeId
      const search = id ? s.fileSearchStateByWorktree[id] : undefined
      const revision = owner.nextSearchRevision()
      return {
        rightSidebarOpen: true,
        rightSidebarTab: 'explorer',
        rightSidebarExplorerView: 'files',
        rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
        ...(id && {
          rightSidebarExplorerViewByWorktree: {
            ...s.rightSidebarExplorerViewByWorktree,
            [id]: 'files'
          }
        }),
        ...(id &&
          search && {
            fileSearchStateByWorktree: {
              ...s.fileSearchStateByWorktree,
              [id]: {
                ...search,
                active: false,
                query: '',
                results: null,
                resultOwner: null,
                error: null,
                loading: false,
                collapsedFiles: new Set<string>(),
                seedRequestId: undefined,
                seedKind: undefined,
                focusRequestId: undefined,
                searchRevision: revision,
                clearDraftRequestId: revision
              }
            }
          })
      }
    }),

  showRightSidebarSearch: (owner, _lease, payload) =>
    owner.set((s) => {
      const next = {
        rightSidebarOpen: true,
        rightSidebarTab: 'explorer' as const,
        rightSidebarExplorerView: 'files' as const,
        rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
        ...(s.activeWorktreeId
          ? {
              rightSidebarExplorerViewByWorktree: {
                ...s.rightSidebarExplorerViewByWorktree,
                [s.activeWorktreeId]: 'files' as const
              }
            }
          : {})
      }
      if (!s.activeWorktreeId) {
        return next
      }

      const query = payload?.query?.trim() ? payload.query : null
      const includePattern = payload?.includePattern?.trim() ? payload.includePattern : null
      const current = s.fileSearchStateByWorktree[s.activeWorktreeId] || defaultFileSearchState()
      // Why: any folder glob seeds; the live draft, not the committed store query, decides the rerun.
      const shouldSeed = Boolean(query || includePattern)
      const shouldFocus = !shouldSeed
      const nextSearchState = {
        ...current,
        ...(query ? { query } : {}),
        ...(includePattern ? { includePattern } : {}),
        ...(shouldSeed
          ? {
              results: null,
              resultOwner: null,
              error: null,
              loading: false,
              searchRevision: owner.nextSearchRevision(),
              collapsedFiles: new Set<string>(),
              seedRequestId: (current.seedRequestId ?? 0) + 1,
              // A filters-only seed must not demote a still-pending query seed.
              seedKind:
                query || (current.seedRequestId !== undefined && current.seedKind === 'query')
                  ? ('query' as const)
                  : ('filters' as const),
              // Why: a query covers the tree from this commit, so the hidden tree never loads first;
              // a filters seed leaves `active` to the field, which owns whether a query is shown.
              ...(query ? { active: true } : {})
            }
          : {}),
        ...(shouldFocus ? { focusRequestId: (current.focusRequestId ?? 0) + 1 } : {})
      }

      return {
        ...next,
        fileSearchStateByWorktree: {
          ...s.fileSearchStateByWorktree,
          [s.activeWorktreeId]: nextSearchState
        }
      }
    })
}

export const localModuleLifecycle: LocalModuleLifecycle<Actions, null> = {
  stateVersion: 1,
  decodeState: (transfer) => {
    // the owner keeps the store and revision counter; there is no generation-local data.
    if (transfer && transfer.value !== null) {
      throw new Error('Incompatible editor action state')
    }
    return null
  },
  prepare: (state) => ({ actions, snapshot: () => state })
}
