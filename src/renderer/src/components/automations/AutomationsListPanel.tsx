import React, { useRef } from 'react'
import { cn } from '@/lib/utils'
import type {
  AutomationRun,
  ExternalAutomationAction,
  ExternalAutomationJob,
  ExternalAutomationManager
} from '../../../../shared/automations-types'
import type { AutomationHostFilter } from '../../../../shared/automation-host-filter'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import type { SshConnectionState } from '../../../../shared/ssh-types'
import type { ProjectHostSetup } from '../../../../shared/project-types'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { RuntimeEnvironmentStatus } from '../../../../shared/runtime-host-status'
import type { AutomationRowAction } from './automation-captured-owner'
import type { AutomationHostTarget } from './automation-host-client'
import {
  createAutomationListEnterHandler,
  getAutomationListArrowNavigationTarget,
  type AutomationListArrowKey
} from './automation-list-keyboard-navigation'
import type { AutomationListRow } from './automation-list-row-identity'
import type { AutomationPaneTab } from './automation-page-state'
import { AutomationListFilterPills } from './AutomationListFilterMenu'
import {
  isAutomationListFilterActive,
  type AutomationListFilter,
  type AutomationListSort,
  type AutomationListSortField,
  type AutomationListViewItem
} from './automation-list-view'
import { automationHostFilterStableKey } from '../../../../shared/automation-host-filter'
import type { AutomationTemplate } from './automation-templates'
import type { ExternalAutomationListEntry } from './external-automation-list-entries'
import type { ExternalAutomationScope } from './external-automation-scope-client'
import { AutomationListLocalRow } from './AutomationListLocalRow'
import { AutomationListExternalRow } from './AutomationListExternalRow'
import { AutomationHostFilterNotice, AutomationHostLoadSummary } from './AutomationHostFilterNotice'
import { AutomationListEmptyView } from './AutomationListEmptyView'
import { resolveAutomationListEmptyState } from './automation-list-empty-state'
import type { AutomationListSearchCounts } from './use-automation-list-search'
import type { AutomationHostCatalogView } from './use-automation-host-catalog'
import type { AutomationHostRecoveryAction } from './automation-host-status-descriptors'
import type { AutomationHostCatalogEntry } from './automation-host-catalog-types'
import { useAutomationListFocusRecovery } from './use-automation-list-focus-recovery'
import { LIST_TABLE_CONTAINER_CLASS } from '@/lib/list-table-layout'
import { translate } from '@/i18n/i18n'
import { AutomationTemplateEmptyState } from './AutomationTemplateEmptyState'
import { AutomationListTableHeader } from './AutomationListTableHeader'
import { AutomationListToolbar } from './AutomationListToolbar'
import { RAIL_PAGE_GUTTER_X, RailPageError, RailPageNotice } from '@/components/rail-page/RailPage'
import { AutomationsPageSkeleton } from './AutomationsPageSkeleton'

const TEMPLATE_EMPTY_STATES: ReadonlySet<string> = new Set(['host-empty', 'all-hosts-empty'])
const EMPTY_AUTOMATION_RUNS: ReadonlyMap<string, AutomationRun> = new Map()

export type AutomationsListPanelProps = {
  rail?: {
    count: number | null
    projectCount: number | null
    loading: boolean
    loadError: string | null
    notice?: React.ReactNode
  }
  hasListItems: boolean
  hasFilteredListItems: boolean
  listSearchQuery: string
  isListSearchQueryTooLarge: boolean
  onListSearchQueryChange: (query: string) => void
  listFilter: AutomationListFilter
  onListFilterChange: (filter: AutomationListFilter) => void
  searchCounts: AutomationListSearchCounts
  hostCatalog: AutomationHostCatalogView
  externalManagersUncheckedNotice: string | null
  onSelectHost: (filter: AutomationHostFilter) => void
  onRecoverHost: (
    action: AutomationHostRecoveryAction,
    entry?: AutomationHostCatalogEntry | null
  ) => void
  /** Both collections as one list in render order; the sort spans local and external rows. */
  sortedListItems: readonly AutomationListViewItem[]
  listSort: AutomationListSort | null
  onListSortChange: (field: AutomationListSortField) => void
  selectedRowKey: string | null
  selectedExternalKey: string | null
  selectedExternal?: ExternalAutomationListEntry | null
  relativeNow: number
  repoMap: ReadonlyMap<string, Repo>
  worktreeMap: ReadonlyMap<string, Worktree>
  repoForRow?: (row: AutomationListRow) => Repo | undefined
  worktreeForRow?: (row: AutomationListRow, repo: Repo | undefined) => Worktree | undefined
  projectHostSetups: readonly ProjectHostSetup[]
  sshConnectionStates: ReadonlyMap<string, Pick<SshConnectionState, 'status'>>
  runtimeStatusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
  hostTargetFor: (row: AutomationListRow) => AutomationHostTarget | null
  hostLabelById?: ReadonlyMap<string, string>
  isActionEnabled: (row: AutomationListRow, action: AutomationRowAction) => boolean
  externalActionKey: string | null
  selectAutomationRow: (rowKey: string | null) => void
  selectExternalKey: (externalKey: string | null) => void
  setActivePaneTab: (tab: AutomationPaneTab) => void
  runNow: (row: AutomationListRow) => void
  openEditDialog: (row: AutomationListRow) => void
  toggleAutomation: (row: AutomationListRow) => void
  requestDeleteAutomation: (row: AutomationListRow) => void
  requestExternalAction: (
    manager: ExternalAutomationManager,
    job: ExternalAutomationJob,
    action: ExternalAutomationAction,
    scope: ExternalAutomationScope
  ) => void
  openCreateDialog: (template?: AutomationTemplate) => void
  canCreateAutomation: boolean
  onOpenDetail: () => void
  onRefresh: () => void
  isRefreshing: boolean
  onOpenRuns: () => void
}

export function AutomationsListPanel(props: AutomationsListPanelProps): React.JSX.Element {
  const {
    rail,
    hasListItems,
    hasFilteredListItems,
    listSearchQuery,
    isListSearchQueryTooLarge,
    onListSearchQueryChange,
    listFilter,
    onListFilterChange,
    searchCounts,
    hostCatalog,
    externalManagersUncheckedNotice,
    onSelectHost,
    onRecoverHost,
    sortedListItems,
    listSort,
    onListSortChange,
    selectedRowKey,
    selectedExternalKey,
    relativeNow,
    repoMap,
    worktreeMap,
    repoForRow,
    worktreeForRow,
    projectHostSetups,
    sshConnectionStates,
    runtimeStatusByEnvironmentId,
    hostTargetFor,
    hostLabelById,
    isActionEnabled,
    externalActionKey,
    selectAutomationRow,
    selectExternalKey,
    setActivePaneTab,
    runNow,
    openEditDialog,
    toggleAutomation,
    requestDeleteAutomation,
    requestExternalAction,
    openCreateDialog,
    canCreateAutomation,
    onOpenDetail,
    onRefresh,
    isRefreshing,
    onOpenRuns
  } = props
  const listRef = useRef<HTMLDivElement>(null)
  // Hosts moved into the Filters menu, so its toolbar row is the focus fallback now.
  const toolbarRef = useRef<HTMLDivElement>(null)
  const pendingKeyboardScrollRef = useRef(false)
  const hasPiBoltAutomation = sortedListItems.some(
    (item) => item.kind === 'local' && item.agentId === PI_BOLT_AGENT_ID
  )
  // Why: keyboard traversal and focus recovery read render order, which the sort owns.
  const rowKeys = React.useMemo(
    () => sortedListItems.filter((item) => item.kind === 'local').map((item) => item.id),
    [sortedListItems]
  )
  const visibleItems = React.useMemo(
    () => sortedListItems.map((item) => ({ kind: item.kind, id: item.id })),
    [sortedListItems]
  )
  useAutomationListFocusRecovery({
    rowKeys,
    containerRef: listRef,
    fallbackRef: toolbarRef
  })
  const handleSearchArrowNavigate = React.useCallback(
    (key: AutomationListArrowKey) => {
      const next = getAutomationListArrowNavigationTarget({
        items: visibleItems,
        selectedId: selectedRowKey,
        selectedExternalKey,
        key
      })
      if (!next) {
        return
      }
      const alreadySelected =
        next.kind === 'local'
          ? selectedExternalKey === null && selectedRowKey === next.id
          : selectedExternalKey === next.id
      if (alreadySelected) {
        listRef.current
          ?.querySelector('[data-current="true"]')
          ?.scrollIntoView({ block: 'nearest' })
        return
      }
      pendingKeyboardScrollRef.current = true
      if (next.kind === 'local') {
        selectExternalKey(null)
        selectAutomationRow(next.id)
      } else {
        selectAutomationRow(null)
        selectExternalKey(next.id)
        setActivePaneTab('overview')
      }
    },
    [
      selectAutomationRow,
      selectExternalKey,
      selectedExternalKey,
      selectedRowKey,
      setActivePaneTab,
      visibleItems
    ]
  )
  const handleSearchEnter = createAutomationListEnterHandler({
    items: visibleItems,
    selectedId: selectedRowKey,
    selectedExternalKey,
    selectAutomationRow,
    selectExternalKey,
    setActivePaneTab,
    onOpenDetail
  })
  React.useEffect(() => {
    if (!pendingKeyboardScrollRef.current) {
      return
    }
    pendingKeyboardScrollRef.current = false
    listRef.current?.querySelector('[data-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selectedExternalKey, selectedRowKey])
  const listFilterActive = isAutomationListFilterActive(listFilter)
  // A leftover single-host query scope from before hosts moved into the Filters menu.
  const legacyScopeStableKey = automationHostFilterStableKey(hostCatalog.resolution.effective)
  const menuHostKeys = listFilter.hostStableKeys ?? []
  const selectedHostLabel =
    menuHostKeys.length > 0
      ? menuHostKeys
          .map(
            (stableKey) =>
              hostCatalog.entries.find((entry) => entry.stableKey === stableKey)?.label ?? stableKey
          )
          .join(', ')
      : legacyScopeStableKey === null
        ? null
        : (hostCatalog.resolution.entry?.label ??
          translate('auto.components.automations.hostPicker.loadingHost', 'Loading host…'))
  const emptyStateInput = {
    resolution: hostCatalog.resolution,
    ...searchCounts,
    filterActive: listFilterActive
  }
  const emptyState = resolveAutomationListEmptyState(emptyStateInput)
  const rowProps = {
    selectedRowKey,
    isSelectedLocal: selectedExternalKey === null,
    lastRunByAutomationId: EMPTY_AUTOMATION_RUNS,
    relativeNow,
    repoMap,
    worktreeMap,
    repoForRow,
    worktreeForRow,
    projectHostSetups,
    sshConnectionStates,
    runtimeStatusByEnvironmentId,
    hostTargetFor,
    hostLabelById,
    isActionEnabled,
    onSelect: (rowKey: string) => {
      selectExternalKey(null)
      selectAutomationRow(rowKey)
      onOpenDetail()
    },
    onRunNow: runNow,
    onEdit: openEditDialog,
    onToggle: toggleAutomation,
    onDelete: requestDeleteAutomation
  }

  return (
    <section
      className={cn('flex min-h-0 flex-1 flex-col overflow-hidden', !rail && 'px-3 pb-4 md:px-5')}
      data-contextual-tour-target="automations-list"
    >
      <AutomationListToolbar
        rail={rail}
        toolbarRef={toolbarRef}
        listSearchQuery={listSearchQuery}
        isListSearchQueryTooLarge={isListSearchQueryTooLarge}
        onListSearchQueryChange={onListSearchQueryChange}
        onSearchArrowNavigate={handleSearchArrowNavigate}
        onSearchEnter={handleSearchEnter}
        listFilter={listFilter}
        onListFilterChange={onListFilterChange}
        hostEntries={hostCatalog.entries}
        piBoltApplies={hasPiBoltAutomation}
        onRefresh={onRefresh}
        isRefreshing={isRefreshing}
        onOpenRuns={onOpenRuns}
        openCreateDialog={openCreateDialog}
        canCreateAutomation={canCreateAutomation}
      />

      {rail?.notice}
      {rail?.loadError ? (
        <RailPageNotice>
          <RailPageError message={rail.loadError} onRetry={onRefresh} busy={isRefreshing} />
        </RailPageNotice>
      ) : null}

      {listFilterActive || legacyScopeStableKey !== null ? (
        <div
          className={cn(
            'flex flex-wrap items-center gap-1.5',
            rail ? `py-2 ${RAIL_PAGE_GUTTER_X}` : 'pb-3'
          )}
        >
          <AutomationListFilterPills
            filter={listFilter}
            onChange={onListFilterChange}
            hostLabel={selectedHostLabel}
            onClearHost={() => {
              onListFilterChange({ ...listFilter, hostStableKeys: [] })
              onSelectHost({ kind: 'all' })
            }}
          />
        </div>
      ) : null}
      <AutomationHostFilterNotice
        resolution={hostCatalog.resolution}
        onRecover={(action) => onRecoverHost(action)}
        className={cn('mb-2', rail && 'mx-4 @min-[40rem]/rail-page:mx-6')}
      />
      <AutomationHostLoadSummary {...hostCatalog.loadCounts} />
      {externalManagersUncheckedNotice && externalManagersUncheckedNotice !== rail?.loadError ? (
        <p
          className={cn('pb-2 text-2xs text-muted-foreground', rail && RAIL_PAGE_GUTTER_X)}
          data-external-managers="unchecked"
        >
          {externalManagersUncheckedNotice}
        </p>
      ) : null}

      <div
        ref={listRef}
        className={cn(
          'scrollbar-sleek min-h-0 flex-1 overflow-auto',
          rail ? 'px-3 @max-[40rem]/rail-page:px-1' : LIST_TABLE_CONTAINER_CLASS
        )}
      >
        {rail?.loading ? (
          <AutomationsPageSkeleton rowsOnly />
        ) : hasFilteredListItems ? (
          <div className="min-w-full w-fit">
            <AutomationListTableHeader sort={listSort} onSort={onListSortChange} />
            <div className="divide-y divide-border/50">
              {sortedListItems.map((item) =>
                item.kind === 'local' ? (
                  <AutomationListLocalRow key={item.id} {...rowProps} row={item.row} />
                ) : (
                  <AutomationListExternalRow
                    key={item.id}
                    entry={item.entry}
                    selectedExternalKey={selectedExternalKey}
                    relativeNow={relativeNow}
                    sshConnectionStates={sshConnectionStates}
                    externalActionKey={externalActionKey}
                    onSelect={(entryKey) => {
                      selectAutomationRow(null)
                      selectExternalKey(entryKey)
                      setActivePaneTab('overview')
                      onOpenDetail()
                    }}
                    onRequestAction={requestExternalAction}
                  />
                )
              )}
            </div>
          </div>
        ) : !rail?.loadError ? (
          <AutomationListEmptyView
            {...emptyStateInput}
            onRecover={(action) => onRecoverHost(action)}
          />
        ) : null}

        {!rail?.loading &&
        !rail?.loadError &&
        !hasListItems &&
        TEMPLATE_EMPTY_STATES.has(emptyState.kind) ? (
          <AutomationTemplateEmptyState onOpenCreate={openCreateDialog} />
        ) : null}
      </div>
    </section>
  )
}
