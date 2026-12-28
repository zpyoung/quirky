import React from 'react'
import { History, Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  RAIL_PAGE_HIDE_NARROW,
  RailPageHeader,
  RailPageRefreshButton,
  RailPageToolbar
} from '@/components/rail-page/RailPage'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { AutomationHostCatalogEntry } from './automation-host-catalog-types'
import type { AutomationListArrowKey } from './automation-list-keyboard-navigation'
import { clampAutomationListSearchQueryInput } from './automation-list-search'
import type { AutomationListFilter } from './automation-list-view'
import { AutomationListSearchField } from './AutomationListSearchField'
import { AutomationListFilterMenu } from './AutomationListFilterMenu'
import type { AutomationTemplate } from './automation-templates'

type AutomationListToolbarProps = {
  rail?: { count: number | null; projectCount: number | null }
  /** Focus fallback for the list: the controls that produced the rows. */
  toolbarRef: React.RefObject<HTMLDivElement | null>
  listSearchQuery: string
  isListSearchQueryTooLarge: boolean
  onListSearchQueryChange: (query: string) => void
  onSearchArrowNavigate: (key: AutomationListArrowKey) => void
  onSearchEnter: () => void
  listFilter: AutomationListFilter
  onListFilterChange: (filter: AutomationListFilter) => void
  hostEntries: readonly AutomationHostCatalogEntry[]
  /** Offer the Pi-Bolt agent filter only when a listed automation uses it. */
  piBoltApplies?: boolean
  onRefresh: () => void
  isRefreshing: boolean
  onOpenRuns: () => void
  openCreateDialog: (template?: AutomationTemplate) => void
  canCreateAutomation: boolean
}

export function AutomationListToolbar({
  rail,
  toolbarRef,
  listSearchQuery,
  isListSearchQueryTooLarge,
  onListSearchQueryChange,
  onSearchArrowNavigate,
  onSearchEnter,
  listFilter,
  onListFilterChange,
  hostEntries,
  piBoltApplies,
  onRefresh,
  isRefreshing,
  onOpenRuns,
  openCreateDialog,
  canCreateAutomation
}: AutomationListToolbarProps): React.JSX.Element {
  const refreshLabel = translate(
    'auto.components.automations.AutomationsPage.19a6e30eae',
    'Refresh automations'
  )
  const createLabel = translate(
    'auto.components.automations.AutomationsPage.newAutomation',
    'New Automation'
  )
  const search = (
    <AutomationListSearchField
      className={rail ? 'w-full min-w-0' : 'w-full max-w-xs'}
      query={listSearchQuery}
      isTooLarge={isListSearchQueryTooLarge}
      onQueryChange={(query) => onListSearchQueryChange(clampAutomationListSearchQueryInput(query))}
      onClear={() => onListSearchQueryChange('')}
      onArrowNavigate={onSearchArrowNavigate}
      onEnter={onSearchEnter}
    />
  )
  const filters = (
    <AutomationListFilterMenu
      filter={listFilter}
      onChange={onListFilterChange}
      hostEntries={hostEntries}
      piBoltApplies={piBoltApplies}
    />
  )
  const runsLabel = translate('auto.components.automations.AutomationListToolbar.runs', 'Runs')
  const runs = (
    <Button
      type="button"
      variant={rail ? 'ghost' : 'outline'}
      size="sm"
      onClick={onOpenRuns}
      data-contextual-tour-target="automations-runs"
    >
      <History className="size-4" />
      <span className={rail ? RAIL_PAGE_HIDE_NARROW : undefined}>{runsLabel}</span>
    </Button>
  )
  const create = (
    <Button
      type="button"
      size="sm"
      className="shrink-0"
      onClick={() => openCreateDialog()}
      disabled={!canCreateAutomation}
      data-contextual-tour-target="automations-create"
    >
      <Plus className="size-4" />
      <span className={rail ? RAIL_PAGE_HIDE_NARROW : undefined}>{createLabel}</span>
    </Button>
  )
  if (rail) {
    const quickFilters = [
      {
        label: translate('auto.components.automations.AutomationListFilterMenu.all', 'All'),
        status: 'all',
        lastRun: 'all'
      },
      {
        label: translate('auto.components.automations.AutomationListToolbar.failing', 'Failing'),
        status: 'all',
        lastRun: 'failed'
      },
      {
        label: translate('auto.components.automations.AutomationDetail.b09b2384fd', 'Paused'),
        status: 'paused',
        lastRun: 'all'
      }
    ] as const
    return (
      <>
        <RailPageHeader
          title={translate('auto.components.automations.AutomationsPage.77c2778945', 'Automations')}
          count={rail.count}
          meta={
            rail.projectCount === 1
              ? translate(
                  'auto.components.automations.AutomationListToolbar.projectCountOne',
                  'across 1 project'
                )
              : rail.projectCount == null
                ? null
                : translate(
                    'auto.components.automations.AutomationListToolbar.projectCountMany',
                    'across {{count}} projects',
                    { count: rail.projectCount }
                  )
          }
          actions={
            <>
              {runs}
              <RailPageRefreshButton
                label={refreshLabel}
                busy={isRefreshing}
                onRefresh={onRefresh}
              />
              {create}
            </>
          }
        />
        <RailPageToolbar ref={toolbarRef}>
          <div className="flex flex-wrap items-center gap-1.5">
            {quickFilters.map(({ label, status, lastRun }) => {
              const active = listFilter.status === status && listFilter.lastRun === lastRun
              return (
                <Button
                  key={`${status}:${lastRun}`}
                  type="button"
                  variant={active ? 'secondary' : 'ghost'}
                  size="xs"
                  aria-pressed={active}
                  onClick={() => onListFilterChange({ ...listFilter, status, lastRun })}
                >
                  {label}
                </Button>
              )
            })}
            {filters}
          </div>
          <div className="ml-auto min-w-40 flex-1 basis-48 md:max-w-xs">{search}</div>
        </RailPageToolbar>
      </>
    )
  }
  return (
    <div className="flex shrink-0 items-end justify-between gap-3 pb-4">
      <div ref={toolbarRef} className="flex min-w-0 flex-1 items-end gap-2">
        {search}
        {filters}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={refreshLabel}
              onClick={onRefresh}
              disabled={isRefreshing}
              className="shrink-0 border border-border bg-background shadow-none hover:bg-muted/50"
            >
              <RefreshCw className={cn('size-4', isRefreshing && 'animate-spin')} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {refreshLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {runs}
        {create}
      </div>
    </div>
  )
}
