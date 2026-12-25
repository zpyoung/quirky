import { useCallback, useRef } from 'react'
import { saveScreenSnapshot } from '../cache/screen-snapshot'
import { WORKSPACE_VIEW_KEY } from '../cache/workspace-snapshot'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { getMobileWorkspaceLineageGroupKey } from '../worktree/mobile-workspace-lineage'
import {
  applyDesktopViewSettings,
  buildWorkspaceViewSettingsUpdate,
  switchMobileView,
  type HostViewReads,
  type MobileViewPatch,
  type MobileViewState,
  type WorkspaceViewSettings
} from '../worktree/workspace-view-settings'
import type { Worktree } from '../worktree/workspace-list-sections'
import { useAutoCardLayoutChoice } from '../worktree/use-auto-card-layout-choice'
import {
  changedWorkspaceRowFilters,
  NO_WORKSPACE_ROW_FILTERS
} from '../../../src/shared/workspace-view/workspace-row-filters'
import {
  hostCardLayoutWrite,
  hostViewSettingsRead,
  hostViewSettingsWrite
} from './host-screen-operations'
import { hostListSettingsRead } from '../transport/settings-read-operations'
import type {
  AgentActivityDisplayMode,
  ProjectOrderBy,
  WorktreeCardProperty
} from '../../../src/shared/ui-chrome-types'
import type { WorktreeCardLayout } from '../../../src/shared/global-settings-types'
import { getWorktreeCardModeUpdates } from '../../../src/shared/worktree/card-properties'
import type { HostScreenState } from './use-host-screen-state'
import { useHostViewSaving } from './use-host-view-saving'
import { applyCollapse, withPendingViewChanges } from './host-view-pending-changes'
import {
  useSwitchedHostPendingViewChanges,
  type PendingViewStatus
} from './use-host-pending-view-changes'
import {
  ALL_WORKSPACE_VIEW_ID,
  omitUiFieldsUnsupportedByOlderHost
} from '../../../src/shared/workspace-view/workspace-view-ui'
import {
  WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY,
  WORKTREE_TAGS_RUNTIME_CAPABILITY
} from '../../../src/shared/worktree-runtime-capabilities'
import type { FilterState } from '../worktree/workspace-list-types'

function omitViewListLayout(patch: MobileViewPatch): MobileViewPatch {
  const { groupBy: _groupBy, sortBy: _sortBy, filters: _filters, ...rest } = patch
  return rest
}

const REFUSED_NOTE = 'The desktop did not take that change.'
const CARD_LAYOUT_NOT_SAVED_NOTE = 'Couldn’t save the card layout on this phone.'
const NO_HOST_CAPABILITIES: readonly string[] = []
const NOTHING_PENDING: PendingViewStatus = { pending: [], stale: false }

export function useHostViewSettings(args: {
  client: RpcClient | null
  connState: ConnectionState
  hostId?: string
  state: HostScreenState
  /** What the host's status advertised; unknown counts as no tags support. */
  hostCapabilities?: readonly string[]
}) {
  const { client, connState, hostId, state, hostCapabilities = NO_HOST_CAPABILITIES } = args
  const hostSupportsTags = hostCapabilities.includes(WORKTREE_TAGS_RUNTIME_CAPABILITY)
  const hostSupportsViewActivityFilters = hostCapabilities.includes(
    WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY
  )
  const { clientRef, setActionError, setShowPinnedInGroups, setView, viewRef } = state

  const { autoCardLayout, saveAutoCardLayout } = useAutoCardLayoutChoice()
  const localEditsRef = useRef(0)
  // Null unless the page lists from the feed: the changes the desktop has not answered.
  const pendingViewChanges = useSwitchedHostPendingViewChanges(client)
  const pendingChanges = pendingViewChanges?.controls ?? null

  // The one writer of the view: the ref is its synchronous mirror for edits made before a render.
  const applyViewState = useCallback((next: MobileViewState) => {
    viewRef.current = next
    setView(next)
  }, [])

  // Merge the desktop's shared view settings (PersistedUIState) onto local state so desktop changes appear here.
  const syncViewSettingsFromDesktop = useCallback(
    async (options: { resend?: boolean } = {}) => {
      if (!client || connState !== 'connected') {
        return
      }
      const requestClient = client
      const editsAtRequest = localEditsRef.current
      const opsAtRequest = pendingChanges?.lastOpId() ?? 0
      try {
        // Each half applies on its own, so one failing read does not hold back the other.
        const [uiReply, settingsReply] = await Promise.all([
          hostViewSettingsRead.request(requestClient).catch(() => null),
          hostListSettingsRead.request(requestClient).catch(() => null)
        ])
        // Why the client, not the host id: a new host always arrives with a new client.
        if (clientRef.current !== requestClient) {
          return
        }
        const hostSettings = settingsReply
          ? hostListSettingsRead.interpret(settingsReply)
          : { accepted: false as const }
        if (hostSettings.accepted) {
          setShowPinnedInGroups(hostSettings.value.showPinnedWorktreesInGroups)
        }
        const uiRead = uiReply ? hostViewSettingsRead.interpret(uiReply) : null
        const read = uiRead?.accepted ? uiRead.value : undefined
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
        const ui = read as HostViewReads | undefined
        if (hostId && ui) {
          saveScreenSnapshot(hostId, WORKSPACE_VIEW_KEY, ui)
        }
        // What the desktop had not answered when the read went out still shows as asked.
        const waiting =
          pendingChanges && ui
            ? pendingChanges.reconcile(ui, {
                resend: options.resend === true,
                sentByOpId: opsAtRequest
              })
            : []
        // Why skip after a local edit: this reply may predate it; the edit's own change event re-reads.
        if (localEditsRef.current !== editsAtRequest) {
          return
        }
        let next = ui
          ? withPendingViewChanges(applyDesktopViewSettings(viewRef.current, ui), waiting)
          : viewRef.current
        if (hostSettings.accepted) {
          const { compactWorktreeCards, newCardStyle } = hostSettings.value
          next = { ...next, compactWorktreeCards, newCardStyle }
        }
        if (next !== viewRef.current) {
          applyViewState(next)
        }
      } catch {
        // Transient transport failure; retry on the next focus/connect.
      }
    },
    [client, connState, hostId, applyViewState, pendingChanges]
  )
  // A refusal undoes the change by re-reading what the desktop holds.
  const refused = useCallback(() => {
    setActionError(REFUSED_NOTE)
    void syncViewSettingsFromDesktop()
  }, [setActionError, syncViewSettingsFromDesktop])

  // Apply the change locally, then patch the desktop's shared store (ui.set) so both apps stay in sync.
  const persistViewSettings = useCallback(
    (patch: MobileViewPatch, options: { cardLayoutPreset?: boolean } = {}) => {
      localEditsRef.current += 1
      const previous = viewRef.current
      const next: MobileViewState = {
        ...previous,
        ...patch,
        filters: { ...previous.filters, ...patch.filters }
      }
      applyViewState(next)
      if (!client) {
        return
      }
      // Send only the touched fields: the host merges partial updates, so a stale
      // mirror can no longer revert sibling settings another client just changed
      // (STA-5781; supersedes the #8873 whole-payload special case).
      // A view the phone switched to is its own: edits over it never reach the desktop's All.
      const hostPatch: MobileViewPatch =
        previous.activeViewId === ALL_WORKSPACE_VIEW_ID ? patch : omitViewListLayout(patch)
      const payload: WorkspaceViewSettings = omitUiFieldsUnsupportedByOlderHost(
        buildWorkspaceViewSettingsUpdate(hostPatch, next, options),
        hostSupportsTags,
        hostSupportsViewActivityFilters
      )
      if (Object.keys(payload).length === 0) {
        return
      }
      if (pendingChanges) {
        void pendingChanges
          .sendView(hostPatch, payload)
          .then((outcome) => outcome === 'refused' && refused())
        return
      }
      void hostViewSettingsWrite.request(client, payload).catch(() => {
        // Best-effort: view settings are a convenience preference.
      })
    },
    [
      client,
      applyViewState,
      pendingChanges,
      refused,
      hostSupportsTags,
      hostSupportsViewActivityFilters
    ]
  )

  const switchView = useCallback(
    (viewId: string) => {
      applyViewState(switchMobileView(viewRef.current, viewId))
    },
    [applyViewState]
  )

  const applySavedView = useCallback(
    (next: MobileViewState) => {
      localEditsRef.current += 1
      applyViewState(next)
    },
    [applyViewState]
  )
  const { canSaveViews, saveView } = useHostViewSaving({
    client,
    connState,
    hostCapabilities,
    viewRef,
    clientRef,
    applySavedView
  })

  const handleSortChange = useCallback(
    (value: MobileViewState['sortBy']) => {
      persistViewSettings({ sortBy: value })
    },
    [persistViewSettings]
  )

  const setFilter = useCallback(
    <Key extends keyof FilterState>(key: Key, value: FilterState[Key]) => {
      persistViewSettings({ filters: { [key]: value } })
    },
    [persistViewSettings]
  )

  const toggleRepoFilter = useCallback(
    (repoId: string) => {
      const current = viewRef.current.filters.filterRepoIds
      setFilter(
        'filterRepoIds',
        current.includes(repoId) ? current.filter((id) => id !== repoId) : [...current, repoId]
      )
    },
    [setFilter]
  )

  // Why every filter: Clear filters on the desktop resets them all, not only the ones shown here.
  const clearFilters = useCallback(() => {
    persistViewSettings({
      // Only what differs: an older host's strict ui.set refuses a key it does not know.
      filters: changedWorkspaceRowFilters(viewRef.current.filters, NO_WORKSPACE_ROW_FILTERS)
    })
  }, [persistViewSettings])

  const handleGroupChange = useCallback(
    (value: MobileViewState['groupBy']) => {
      persistViewSettings({ groupBy: value })
    },
    [persistViewSettings]
  )

  const setProjectOrderBy = useCallback(
    (value: ProjectOrderBy) => persistViewSettings({ projectOrderBy: value }),
    [persistViewSettings]
  )

  const setAgentActivityDisplayMode = useCallback(
    (value: AgentActivityDisplayMode) => persistViewSettings({ agentActivityDisplayMode: value }),
    [persistViewSettings]
  )

  const toggleCardProperty = useCallback(
    (property: WorktreeCardProperty) => {
      const current = viewRef.current.worktreeCardProperties
      persistViewSettings({
        worktreeCardProperties: current.includes(property)
          ? current.filter((candidate) => candidate !== property)
          : [...current, property]
      })
    },
    [persistViewSettings]
  )

  const chooseAutoCardLayout = useCallback(
    (on: boolean) => {
      void saveAutoCardLayout(on).catch(() => setActionError(CARD_LAYOUT_NOT_SAVED_NOTE))
    },
    [saveAutoCardLayout, setActionError]
  )

  // Why both halves: a layout is a preset, so the desktop also resets the shown properties.
  // Why the setting first: a host that refuses it must not be left with the other layout's preset.
  const setCardLayout = useCallback(
    (layout: WorktreeCardLayout) => {
      if (layout === 'auto') {
        chooseAutoCardLayout(true)
        return
      }
      // Leaving Auto for the shared layout already in force must not reset the shared properties.
      if (autoCardLayout && viewRef.current.compactWorktreeCards === (layout === 'compact')) {
        chooseAutoCardLayout(false)
        return
      }
      if (!client) {
        return
      }
      const updates = getWorktreeCardModeUpdates(layout === 'compact' ? 'Compact' : 'Default')
      void (async () => {
        try {
          const reply = await hostCardLayoutWrite.request(client, updates.settings)
          if (!hostCardLayoutWrite.interpret(reply).accepted || clientRef.current !== client) {
            return
          }
        } catch {
          return
        }
        if (autoCardLayout) {
          chooseAutoCardLayout(false)
        }
        persistViewSettings(
          {
            worktreeCardProperties: updates.ui.worktreeCardProperties,
            compactWorktreeCards: updates.settings.compactWorktreeCards
          },
          { cardLayoutPreset: true }
        )
      })()
    },
    [client, persistViewSettings, autoCardLayout, chooseAutoCardLayout]
  )

  const toggleCollapsed = useCallback(
    (key: string) => {
      // One section's change, so another device's edit to a sibling section is kept.
      if (pendingChanges && client) {
        const collapsed = !viewRef.current.collapsedGroups.includes(key)
        localEditsRef.current += 1
        applyViewState(applyCollapse(viewRef.current, key, collapsed))
        void pendingChanges.sendCollapse(key, collapsed).then((outcome) => {
          if (outcome === 'unavailable') {
            persistViewSettings({ collapsedGroups: [...viewRef.current.collapsedGroups] })
          } else if (outcome === 'refused') {
            refused()
          }
        })
        return
      }
      const next = new Set(viewRef.current.collapsedGroups)
      if (!next.delete(key)) {
        next.add(key)
      }
      persistViewSettings({ collapsedGroups: [...next] })
    },
    [client, applyViewState, persistViewSettings, pendingChanges, refused]
  )
  const toggleWorktreeLineage = useCallback(
    (item: Worktree) =>
      toggleCollapsed(item.lineageGroupKey ?? getMobileWorkspaceLineageGroupKey(item)),
    [toggleCollapsed]
  )

  return {
    /** This phone's own choice; the host's layout stays in `state.view`. */
    autoCardLayout,
    canSaveViews,
    saveView,
    clearFilters,
    pendingViewChanges: pendingViewChanges?.status ?? NOTHING_PENDING,
    setAgentActivityDisplayMode,
    setCardLayout,
    setProjectOrderBy,
    toggleCardProperty,
    handleGroupChange,
    handleSortChange,
    switchView,
    syncViewSettingsFromDesktop,
    toggleCollapsed,
    setFilter,
    toggleRepoFilter,
    toggleWorktreeLineage
  }
}
