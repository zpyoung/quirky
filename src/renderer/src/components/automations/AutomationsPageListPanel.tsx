import React from 'react'
import type { AutomationsPageController } from './use-automations-page-controller'
import { AutomationsListPanel } from './AutomationsListPanel'
import { nextAutomationListSort } from './automation-list-view'
import { getRepoExecutionHostId } from '../../../../shared/execution-host'
import { translate } from '@/i18n/i18n'
import { useRailPageMode } from '@/components/rail-page/rail-page-mode'
import { automationHostLoadSummaryMessage } from './AutomationHostFilterNotice'

export function AutomationsPageListPanel({
  controller,
  onOpenDetail,
  notice
}: {
  controller: AutomationsPageController
  onOpenDetail: () => void
  notice?: React.ReactNode
}): React.JSX.Element {
  const railPage = useRailPageMode()
  const {
    store,
    local,
    list,
    destination,
    pageRefresh,
    runActions,
    editorActions,
    managementActions,
    externalActions,
    presentation
  } = controller
  const {
    projectHostSetups,
    repoMap,
    worktreeMap,
    repoForRow,
    sshConnectionStates,
    runtimeStatusByEnvironmentId
  } = store
  const {
    listSearchQuery,
    setListSearchQuery,
    listFilter,
    setListFilter,
    relativeNow,
    externalActionKey,
    setActivePaneTab,
    isLoading,
    setPageView
  } = local
  const {
    hostCatalog,
    hasListItems,
    hasFilteredListItems,
    isListSearchQueryTooLarge,
    selectedRow,
    selectedExternal,
    searchCounts
  } = list
  const onListFilterChange = (next: typeof listFilter): void => {
    setListFilter(next)
    if ((next.hostStableKeys?.length ?? 0) > 0 && hostCatalog.resolution.effective.kind !== 'all') {
      hostCatalog.selectHost({ kind: 'all' })
    }
  }
  const { failedHostCount, totalHostCount } = hostCatalog.loadCounts
  const catalogLoading =
    railPage &&
    hostCatalog.entries.some(
      (entry) => entry.catalogState !== 'removed' && entry.authorityHealth === 'loading'
    )
  const railBusy = isLoading || catalogLoading || list.scopedExternal.loading
  const loadError =
    railPage && hostCatalog.resolution.effective.kind === 'all'
      ? (automationHostLoadSummaryMessage(failedHostCount, totalHostCount) ??
        list.externalManagersUncheckedNotice ??
        (!hasListItems && !railBusy && local.failedAuthorityKeys.size > 0
          ? translate(
              'auto.components.automations.AutomationsPage.loadFailed',
              'Could not load automations.'
            )
          : null))
      : null
  // Scoped rows stay authoritative after a legacy unscoped failure; unanswered fallback rows do not.
  const catalogComplete =
    railPage &&
    !railBusy &&
    !loadError &&
    (hostCatalog.rows.answered || local.failedAuthorityKeys.size === 0) &&
    hostCatalog.resolution.effective.kind === 'all' &&
    !listFilter.hostStableKeys?.length &&
    failedHostCount === 0 &&
    list.scopedExternal.failures.length === 0 &&
    hostCatalog.entries.every(
      (entry) => entry.catalogState === 'removed' || entry.catalogState === 'authoritative'
    )
  const projectCount = React.useMemo(() => {
    if (
      !catalogComplete ||
      list.externalAutomationEntries.length > 0 ||
      list.visibleRows.length === 0
    ) {
      return null
    }
    const projects = new Set<string>()
    for (const row of list.visibleRows) {
      const repo = repoForRow(row)
      if (!repo) {
        return null
      }
      projects.add(JSON.stringify([getRepoExecutionHostId(repo), repo.id]))
    }
    return projects.size
  }, [catalogComplete, list.externalAutomationEntries.length, list.visibleRows, repoForRow])
  return (
    <AutomationsListPanel
      rail={
        railPage
          ? {
              count: catalogComplete
                ? list.visibleRows.length + list.externalAutomationEntries.length
                : null,
              projectCount,
              loading: railBusy && !hasListItems && !loadError,
              loadError,
              notice
            }
          : undefined
      }
      hasListItems={hasListItems}
      hasFilteredListItems={hasFilteredListItems}
      listSearchQuery={listSearchQuery}
      isListSearchQueryTooLarge={isListSearchQueryTooLarge}
      onListSearchQueryChange={setListSearchQuery}
      listFilter={listFilter}
      onListFilterChange={onListFilterChange}
      searchCounts={{
        ...searchCounts,
        hostRowCount: list.visibleRows.length + list.externalAutomationEntries.length
      }}
      hostCatalog={hostCatalog}
      externalManagersUncheckedNotice={list.externalManagersUncheckedNotice}
      onSelectHost={hostCatalog.selectHost}
      onRecoverHost={(action, entry) => {
        hostCatalog.recover(action, entry)
        if (action === 'retry') {
          void pageRefresh.refresh()
        }
      }}
      sortedListItems={list.sortedListItems}
      listSort={local.listSort}
      onListSortChange={(field) => local.setListSort(nextAutomationListSort(local.listSort, field))}
      selectedRowKey={selectedRow?.key ?? null}
      selectedExternalKey={local.selectedExternalKey}
      selectedExternal={selectedExternal}
      relativeNow={relativeNow}
      repoMap={repoMap}
      worktreeMap={worktreeMap}
      repoForRow={repoForRow}
      worktreeForRow={store.worktreeForRow}
      projectHostSetups={projectHostSetups}
      sshConnectionStates={sshConnectionStates}
      runtimeStatusByEnvironmentId={runtimeStatusByEnvironmentId}
      hostTargetFor={destination.automationHostTargetFor}
      hostLabelById={presentation.hostLabelById}
      isActionEnabled={destination.isAutomationRowActionEnabled}
      externalActionKey={externalActionKey}
      selectAutomationRow={list.selectAutomationRow}
      selectExternalKey={local.selectExternalKey}
      setActivePaneTab={setActivePaneTab}
      runNow={(row) => void runActions.runNow(row)}
      openEditDialog={(row) => void editorActions.openEditDialog(row)}
      toggleAutomation={(row) => void managementActions.toggleAutomation(row)}
      requestDeleteAutomation={managementActions.requestDeleteAutomation}
      requestExternalAction={externalActions.requestExternalAction}
      openCreateDialog={editorActions.openCreateDialog}
      canCreateAutomation={destination.canCreateAutomation}
      onOpenDetail={onOpenDetail}
      onRefresh={() => {
        hostCatalog.refreshHosts()
        void pageRefresh.refresh()
      }}
      isRefreshing={railPage ? railBusy : isLoading}
      onOpenRuns={() => {
        hostCatalog.selectHost({ kind: 'all' })
        setPageView('runs')
      }}
    />
  )
}
