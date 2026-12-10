import { useCallback, useMemo, useRef } from 'react'
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  SectionList,
  Text,
  View
} from 'react-native'
import { ChevronDown, ChevronRight, Pin } from 'lucide-react-native'
import { AuthFailedBanner } from '../components/AuthFailedBanner'
import { HostDiagnosticsLink } from '../components/HostDiagnosticsLink'
import { HostRouteNoticeBanner } from '../components/HostRouteNoticeBanner'
import { MobileRepoIcon } from '../components/MobileRepoIcon'
import { MobileSearchField } from '../components/MobileSearchField'
import { NewWorkspaceFab, FAB_SIZE } from '../components/NewWorkspaceFab'
import { WorktreeListRow } from '../components/WorktreeListRow'
import { colors, spacing } from '../theme/mobile-theme'
import { useMobilePaletteKey } from '../theme/use-mobile-color-scheme'
import { getWorktreeRowIdentity } from '../worktree/worktree-host-row-identity'
import {
  HostWorkspaceListReopen,
  HostWorkspaceListStates
} from '../worktree/host-workspace-list-states'
import {
  ALL_WORKSPACE_VIEW_ID,
  BUILTIN_NEEDS_YOU_VIEW_ID
} from '../../../src/shared/workspace-view/workspace-view-ui'
import {
  divertWorkstreamMembers,
  isWorktreePinned,
  workspaceKeyOfRow
} from '../worktree/workspace-list-sections'
import { resolveWorktreeHostId } from '../worktree/worktree-host-context-labels'
import { useActiveWorktreeScroll } from '../hooks/use-active-worktree-scroll'
import { WorkstreamListSection } from '../fork-workstreams/WorkstreamListSection'
import {
  useWorkstreams,
  workstreamSessionHref,
  type WorkstreamEntry
} from '../fork-workstreams/use-workstreams'
import {
  buildOneOffRowSummaries,
  oneOffRowKey,
  splitOneOffEntries
} from '../fork-workstreams/one-off-entries'
import { getWorktreeDotStatus } from '../worktree/workspace-list-ordering'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../src/shared/repo-badge-color'
import { getWorktreeCardDetails } from '../../../src/shared/worktree/card-properties'
import { hostScreenStyles as styles } from './host-screen-styles'
import { useRepoLookById } from './host-repo-looks'
import { HostPendingCreationRow } from './host-pending-creation-row'
import type { HostScreenController } from './use-host-screen-controller'
import { WorkspaceSwipeActions } from './WorkspaceSwipeActions'
import { MOBILE_WORKSPACE_LIFECYCLE_RUNTIME_CAPABILITY } from '../../../src/shared/worktree-runtime-capabilities'

export function HostWorkspaceList({ controller }: { controller: HostScreenController }) {
  const paletteKey = useMobilePaletteKey()
  const {
    actions,
    catalog,
    connState,
    contentMaxWidth,
    client,
    deviceScope,
    displayWorktrees,
    embedded,
    forceReconnectHost,
    hostCapabilities,
    hostId,
    insets,
    isReadOnly,
    isWideLayout,
    noticeParam,
    reconnectAttempts,
    routeNotice,
    router,
    sectionsResult,
    setDismissedNotice,
    settings,
    state
  } = controller
  const { repoById } = sectionsResult
  const allWorkstreamEntries = useWorkstreams({ client, connState, hostCapabilities })
  const { workstreams, oneOffs } = useMemo(
    () => splitOneOffEntries(allWorkstreamEntries),
    [allWorkstreamEntries]
  )
  const oneOffByRow = useMemo(() => buildOneOffRowSummaries(oneOffs), [oneOffs])
  const workstreamClaims = useMemo(
    () =>
      allWorkstreamEntries.map(({ summary, members }) => ({
        id: summary.id,
        archivedAt: summary.archivedAt,
        home: summary.home,
        members: [...members],
        oneOff: summary.oneOff
      })),
    [allWorkstreamEntries]
  )
  const rawSections = useMemo(
    () =>
      divertWorkstreamMembers(
        sectionsResult.rawSections,
        workstreamClaims,
        state.repoHostIdByRepoId
      ),
    [sectionsResult.rawSections, workstreamClaims, state.repoHostIdByRepoId]
  )
  const sections = useMemo(
    () =>
      divertWorkstreamMembers(sectionsResult.sections, workstreamClaims, state.repoHostIdByRepoId),
    [sectionsResult.sections, workstreamClaims, state.repoHostIdByRepoId]
  )
  // The controller's scroll hook indexes the undiverted sections, so this list needs its own.
  const activeWorktreeScroll = useActiveWorktreeScroll(sections)
  const openWorkstream = useCallback(
    ({ summary }: WorkstreamEntry) => {
      const { home } = summary
      const homeRow = displayWorktrees.find(
        (row) =>
          workspaceKeyOfRow(row.worktreeId) === home.workspaceKey &&
          resolveWorktreeHostId(row, state.repoHostIdByRepoId) === home.hostId
      )
      if (homeRow) {
        actions.openWorktreeSession(homeRow)
        return
      }
      actions.navigateFromHostList(
        workstreamSessionHref({
          hostId: hostId ?? '',
          workspaceKey: home.workspaceKey,
          executionHostId: home.hostId,
          name: summary.name
        })
      )
    },
    [actions, displayWorktrees, hostId, state.repoHostIdByRepoId]
  )
  const openWorkstreamScreen = useCallback(
    (id: string, name: string) => {
      actions.navigateFromHostList(
        `/h/${encodeURIComponent(hostId ?? '')}/workstream/${encodeURIComponent(id)}?name=${encodeURIComponent(name)}`
      )
    },
    [actions, hostId]
  )
  const openWorkstreamDashboard = useCallback(
    ({ summary }: WorkstreamEntry) => openWorkstreamScreen(summary.id, summary.name),
    [openWorkstreamScreen]
  )
  const oneOffTargets = useRef({ openWorkstreamScreen, oneOffs })
  oneOffTargets.current = { openWorkstreamScreen, oneOffs }
  // stable identity so memoized rows don't re-render when the controller's actions object changes
  const openOneOff = useCallback((workstreamId: string) => {
    const { openWorkstreamScreen: open, oneOffs: current } = oneOffTargets.current
    const target = current.find((entry) => entry.summary.id === workstreamId)
    if (target) {
      open(target.summary.id, target.summary.name)
    }
  }, [])
  const { pending } = settings.pendingViewChanges
  // A collapse the desktop has not answered spins on its header.
  const pendingCollapseKeys = useMemo(
    () => new Set(pending.flatMap((change) => (change.kind === 'collapse' ? [change.key] : []))),
    [pending]
  )
  const repoLookById = useRepoLookById(repoById)
  const { worktreeCardProperties, compactWorktreeCards, newCardStyle } = state.view
  const cardDetails = useMemo(
    () => getWorktreeCardDetails(worktreeCardProperties, { compactWorktreeCards, newCardStyle }),
    [worktreeCardProperties, compactWorktreeCards, newCardStyle]
  )

  return (
    <>
      {connState === 'auth-failed' && (
        <AuthFailedBanner
          canRetry={!!hostId && forceReconnectHost !== null}
          onRetry={() => hostId && forceReconnectHost && void forceReconnectHost(hostId)}
          onRepair={() => router.push('/pair-scan')}
          onRemove={() => state.setConfirmRemoveHost(true)}
        />
      )}

      {connState === 'connected' && deviceScope === 'runtime' ? (
        <HostRouteNoticeBanner
          message="This phone was paired with a desktop access link. Chats may be missing. Use a new code from Settings → Mobile."
          action={{ label: 'Pair again', onPress: () => router.push('/pair-scan') }}
        />
      ) : null}

      {connState !== 'connected' &&
      connState !== 'auth-failed' &&
      state.lastKnownWorktrees?.length > 0 ? (
        <HostRouteNoticeBanner
          message="Desktop offline · Showing last known workspaces"
          action={
            hostId && forceReconnectHost
              ? { label: 'Retry', onPress: () => void forceReconnectHost(hostId) }
              : undefined
          }
        />
      ) : null}

      {connState !== 'connected' && reconnectAttempts >= 3 && hostId ? (
        <HostDiagnosticsLink
          onPress={() =>
            router.push({ pathname: '/connection-log', params: { hostId: String(hostId) } })
          }
        />
      ) : null}

      {/* Why a bounced route landed here (e.g. the workspace was deleted on the desktop). */}
      {routeNotice && (
        <HostRouteNoticeBanner
          message={routeNotice}
          onDismiss={() => setDismissedNotice(noticeParam ?? null)}
        />
      )}

      {/* An action that did not happen. Above the list and dismissible, because the list, the
          header and the confirm it re-opens all have to stay on screen. */}
      {state.actionError !== '' && (
        <HostRouteNoticeBanner
          message={state.actionError}
          tone="failure"
          onDismiss={() => state.setActionError('')}
        />
      )}

      {/* A feed this page cannot read: the host is older or newer than the page. */}
      {controller.feed?.kind === 'reopen' ? (
        <HostWorkspaceListReopen />
      ) : (
        <HostWorkspaceListStates
          connState={connState}
          // A feed-built list is loaded once the feed installs; rows draw before worktree.ps answers.
          worktreesLoaded={
            controller.feed ? controller.feed.kind === 'ready' : state.worktreesLoaded
          }
          // A feed-built list counts its sections, so collapsed ones and a failing worktree.ps never blank it.
          displayCount={controller.feed ? sections.length : displayWorktrees.length}
          sectionCount={sections.length + (workstreams.length > 0 ? 1 : 0)}
          catalogError={state.catalogError}
          search={state.search}
          activeFilterCount={controller.activeFilterCount}
          onShowAll={
            state.view.activeViewId === BUILTIN_NEEDS_YOU_VIEW_ID
              ? () => settings.switchView(ALL_WORKSPACE_VIEW_ID)
              : undefined
          }
        />
      )}

      {(sections.length > 0 || workstreams.length > 0) && controller.feed?.kind !== 'reopen' && (
        <SectionList
          ref={activeWorktreeScroll.sectionListRef}
          sections={sections}
          extraData={paletteKey}
          ListHeaderComponent={
            <WorkstreamListSection
              entries={workstreams}
              onOpen={openWorkstream}
              onOpenDashboard={openWorkstreamDashboard}
            />
          }
          keyExtractor={(w) => w.sectionListKey ?? getWorktreeRowIdentity(w)}
          stickySectionHeadersEnabled={false}
          // Why: keep the search IME up while tapping clear.
          keyboardShouldPersistTaps="handled"
          // Why: react-native-web dismisses on-drag on any scroll, and a narrowing search fires one.
          keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
          onScrollToIndexFailed={activeWorktreeScroll.onScrollToIndexFailed}
          // Why: edge-to-edge under the system nav bar; insets.bottom keeps the last row above it.
          contentContainerStyle={[
            styles.list,
            // Reserve room so the last row stays tappable above the phone's floating "+" (embedded uses the toolbar +).
            { paddingBottom: (embedded ? spacing.lg : FAB_SIZE + spacing.xl) + insets.bottom },
            isWideLayout &&
              !embedded && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
          ]}
          renderSectionHeader={({ section }) => {
            const pendingCreations = section.pendingCreations?.map((creation) => (
              <HostPendingCreationRow key={creation.key} creation={creation} />
            ))
            if (!section.title) {
              return pendingCreations ? <>{pendingCreations}</> : null
            }
            const isCollapsed = controller.collapsedGroups.has(section.key)
            const count =
              section.count ?? rawSections.find((s) => s.key === section.key)?.data.length ?? 0
            // Why: the desktop's header draws its anchor repo's colour and icon.
            const repoSectionLook =
              state.view.groupBy === 'repo' && section.repo
                ? repoLookById.get(section.repo.id)
                : null
            const repoSectionColor = repoSectionLook?.color ?? null
            const repoSectionIcon = repoSectionLook?.icon ?? null
            return (
              <>
                <Pressable
                  style={styles.sectionHeader}
                  onPress={() => settings.toggleCollapsed(section.key)}
                >
                  {isCollapsed ? (
                    <ChevronRight size={12} color={colors.textMuted} style={styles.sectionIcon} />
                  ) : (
                    <ChevronDown size={12} color={colors.textMuted} style={styles.sectionIcon} />
                  )}
                  {section.icon === 'pin' && (
                    <Pin size={12} color={colors.textMuted} style={styles.sectionIcon} />
                  )}
                  {state.view.groupBy === 'repo' ? (
                    <View style={styles.sectionRepoIcon}>
                      <MobileRepoIcon
                        repoIcon={repoSectionIcon}
                        size={14}
                        color={repoSectionColor ?? colors.textSecondary}
                      />
                    </View>
                  ) : null}
                  <Text style={styles.sectionTitle}>{section.title}</Text>
                  <Text style={styles.sectionCount}>{count}</Text>
                  {pendingCollapseKeys.has(section.key) && (
                    <ActivityIndicator
                      size="small"
                      color={colors.textMuted}
                      style={styles.sectionIcon}
                    />
                  )}
                </Pressable>
                {pendingCreations}
              </>
            )
          }}
          ItemSeparatorComponent={ListSeparator}
          // Why (#8498): manual pull-to-refresh forces a fresh snapshot after a stale-cache reconnect.
          refreshControl={
            <RefreshControl
              refreshing={catalog.refreshing}
              onRefresh={catalog.onRefresh}
              tintColor={colors.textSecondary}
              colors={[colors.textSecondary]}
            />
          }
          renderItem={({ item }) => {
            const folder = item.workspaceKind === 'folder-workspace'
            const canWrite =
              !folder || hostCapabilities.includes(MOBILE_WORKSPACE_LIFECYCLE_RUNTIME_CAPABILITY)
            const row = (
              <WorktreeListRow
                item={item}
                oneOff={
                  oneOffByRow.size === 0
                    ? null
                    : (oneOffByRow.get(
                        oneOffRowKey(
                          resolveWorktreeHostId(item, state.repoHostIdByRepoId),
                          workspaceKeyOfRow(item.worktreeId)
                        )
                      ) ?? null)
                }
                onOpenOneOff={openOneOff}
                isReadOnly={isReadOnly}
                status={getWorktreeDotStatus(item)}
                repoColor={repoLookById.get(item.repoId)?.color ?? DEFAULT_REPO_BADGE_COLOR}
                repoIcon={repoLookById.get(item.repoId)?.icon ?? null}
                hideRepo={state.view.groupBy === 'repo' && !item.showProjectName}
                cardDetails={cardDetails}
                agentActivityDisplayMode={state.view.agentActivityDisplayMode}
                onPress={actions.openWorktreeSession}
                onAgentPress={actions.openWorktreeSession}
                statusLive={connState === 'connected' && !item.hostContextHealthLabel}
                onLongPress={canWrite ? state.setActionTarget : undefined}
                onToggleLineage={settings.toggleWorktreeLineage}
              />
            )
            return !embedded &&
              canWrite &&
              connState === 'connected' &&
              hostCapabilities.includes(MOBILE_WORKSPACE_LIFECYCLE_RUNTIME_CAPABILITY) ? (
              <WorkspaceSwipeActions
                unread={item.unread}
                pinned={isWorktreePinned(item, state.pinnedIds)}
                onToggleUnread={() => void actions.toggleUnread(item)}
                onTogglePin={() => actions.togglePin(item)}
              >
                {row}
              </WorkspaceSwipeActions>
            ) : (
              row
            )
          }}
        />
      )}
      {/* Search bar */}
      {state.showSearch && (
        <View
          style={[styles.searchBar, !embedded && { paddingBottom: insets.bottom + spacing.sm }]}
        >
          <MobileSearchField
            value={state.search}
            onChangeText={state.setSearch}
            placeholder="Search workspaces…"
            autoFocus
            // Why: new key per open remounts the focus effect across rapid toggles so the keyboard reappears.
            focusKey={state.showSearch}
            accessibilityLabel="Search workspaces"
          />
        </View>
      )}

      {/* Floating "new workspace" button — phone only; embedded sidebars keep the toolbar +. */}
      {!embedded && !state.showSearch && (
        <NewWorkspaceFab
          onPress={actions.openNewWorktreeModal}
          disabled={connState !== 'connected'}
        />
      )}
    </>
  )
}

function ListSeparator() {
  useMobilePaletteKey()
  return <View style={styles.separator} />
}
