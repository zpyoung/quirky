import { Fragment, useMemo, type ComponentType, type JSX, type ReactNode } from 'react'
import { useAppStore } from '@/store'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Archive } from 'lucide-react'
import { ALL_EXECUTION_HOSTS_SCOPE } from '../../../../shared/execution-host'
import { isWorkspaceViewActivityFiltersActive } from '../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import {
  activeWorkspaceRowFilterKeys,
  countActiveWorkspaceFilters,
  formatActiveFilterLabel
} from '../../../../shared/workspace-view/workspace-row-filters'
import { useShallow } from 'zustand/react/shallow'
import { selectSidebarFilterState, sidebarWorkspaceRowFilters } from './sidebar-filter-actions'
import { FilterToggleRow } from './FilterToggleRow'
import { TagsFilterMenuItem } from './worktree-tags/TagsFilterMenuItem'
import type { WorkspaceViewEditor } from './workspace-views/use-workspace-view-editor'
import { clearWindowViewFilters } from './workspace-views/workspace-view-actions'
import { useSaveViewDialogStore } from './workspace-views/use-save-view-dialog'
import SidebarRepositoryFilterSection from './SidebarRepositoryFilterSection'
import { WorkspaceFilterOptionRow } from './workspace-filter-option-row'
import {
  getSidebarHostVisibilityLabel,
  shouldShowHostScopeControls,
  type SidebarHostOption
} from './sidebar-host-options'
import { useSidebarHostScopeOptions } from './use-sidebar-host-scope-options'
import { SidebarHostScopeMenuSection } from './SidebarHostScopeMenuSection'
import { PROJECT_ORDER_OPTIONS, SORT_OPTIONS } from './sidebar-workspace-option-items'
import {
  WorktreeCardDisplayMenuItem,
  WorktreeCardLayoutMenuItem,
  WorktreeCardPropertiesMenuItem
} from './worktree-card-option-items'
import {
  getShownWorkspaceViewSections,
  type WorkspaceViewMenu,
  type WorkspaceViewOptionKey,
  type WorkspaceViewSection
} from '../../../../shared/workspace-view/workspace-view-options'
import { translate } from '@/i18n/i18n'
import { useHostSupportsViewActivityFilters } from '@/store/slices/ui/ui-update-host-compat'
import { SidebarGroupByToggle } from './SidebarGroupByToggle'
import { WorkspaceActivityOptionRow } from './fork-workspace-activity-window/WorkspaceActivityOptionRow'
import { getForkOnlyFilterCount } from './fork-workspace-activity-window/workspace-filter-chrome'
import { WorkspaceReviewFilterRows } from './fork-workspace-review-filters/WorkspaceReviewFilterRows'

export function useWorkspaceOptionsFilterBadge(): {
  hasAnyFilter: boolean
  activeFilterCount: number
  activeFilterLabel: string
} {
  const filterState = useAppStore(useShallow(selectSidebarFilterState))
  const repos = useAppStore((s) => s.repos)
  const activeFilterCount = useMemo(
    () =>
      countActiveWorkspaceFilters(
        sidebarWorkspaceRowFilters(filterState),
        repos.map((repo) => repo.id)
      ) + getForkOnlyFilterCount(filterState),
    [filterState, repos]
  )
  return {
    hasAnyFilter: activeFilterCount > 0,
    activeFilterCount,
    activeFilterLabel: formatActiveFilterLabel(activeFilterCount)
  }
}

type OptionItemProps = {
  preserveWorkspaceBoardOpen: boolean
  hostOptions: SidebarHostOption[]
  editor: WorkspaceViewEditor
  /** True on a saved view whose host can't store the activity filters. */
  activityFiltersLocked: boolean
}

/** Disables every control inside it, which the toggle rows can't do for themselves. */
function ActivityFiltersLock({
  locked,
  children
}: {
  locked: boolean
  children: ReactNode
}): JSX.Element {
  return locked ? (
    <fieldset disabled className="m-0 min-w-0 border-0 p-0 opacity-50">
      {children}
    </fieldset>
  ) : (
    <>{children}</>
  )
}

function HostsOptionItem({
  preserveWorkspaceBoardOpen,
  hostOptions,
  editor
}: OptionItemProps): JSX.Element {
  const visibleWorkspaceHostIds = editor.filters.visibleHostIds
  return (
    <SidebarHostScopeMenuSection
      hostVisibilityLabel={getSidebarHostVisibilityLabel(
        visibleWorkspaceHostIds ? [...visibleWorkspaceHostIds] : null,
        hostOptions
      )}
      hostOptions={hostOptions}
      preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
      setWorkspaceHostScope={(scope) =>
        editor.patchFilters({
          visibleHostIds: scope === ALL_EXECUTION_HOSTS_SCOPE ? null : [scope]
        })
      }
      visibleWorkspaceHostIds={visibleWorkspaceHostIds ? [...visibleWorkspaceHostIds] : null}
      setVisibleWorkspaceHostIds={(ids) => editor.patchFilters({ visibleHostIds: ids })}
    />
  )
}

function ProjectsOptionItem({ preserveWorkspaceBoardOpen, editor }: OptionItemProps): JSX.Element {
  return (
    <SidebarRepositoryFilterSection
      preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
      filterRepoIds={editor.filters.filterRepoIds}
      setFilterRepoIds={(ids) => editor.patchFilters({ filterRepoIds: ids })}
    />
  )
}

function GroupByOptionItem({ editor }: OptionItemProps): JSX.Element {
  return (
    <div className="px-2 pt-0.5 pb-1">
      <SidebarGroupByToggle groupBy={editor.groupBy} setGroupBy={editor.setGroupBy} />
    </div>
  )
}

function SortByOptionItem({ preserveWorkspaceBoardOpen, editor }: OptionItemProps): JSX.Element {
  const { sortBy, setSortBy } = editor
  const sortLabel = SORT_OPTIONS.find((opt) => opt.id === sortBy)?.label ?? 'Sort'
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <span className="flex flex-1 items-center justify-between">
          <span>
            {translate('auto.components.sidebar.SidebarWorkspaceOptionsMenu.7bada3b1ab', 'Sort by')}
          </span>
          <span className="text-[11px] font-medium text-muted-foreground">{sortLabel}</span>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="w-44"
        data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
      >
        <DropdownMenuRadioGroup
          value={sortBy}
          onValueChange={(value) => {
            const next = SORT_OPTIONS.find((opt) => opt.id === value)
            if (next) {
              setSortBy(next.id)
            }
          }}
        >
          {SORT_OPTIONS.map((opt) => {
            const radioItem = (
              <DropdownMenuRadioItem
                key={opt.id}
                value={opt.id}
                // Keep the menu open so people can compare sort modes and
                // toggle card properties without reopening the same panel.
                onSelect={(e) => e.preventDefault()}
              >
                {opt.label}
              </DropdownMenuRadioItem>
            )
            if (!opt.description) {
              return radioItem
            }
            return (
              <Tooltip key={opt.id}>
                <TooltipTrigger asChild>{radioItem}</TooltipTrigger>
                <TooltipContent side="right" sideOffset={6}>
                  {opt.description}
                </TooltipContent>
              </Tooltip>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

function ProjectOrderOptionItem({ preserveWorkspaceBoardOpen }: OptionItemProps): JSX.Element {
  const projectOrderBy = useAppStore((s) => s.projectOrderBy)
  const setProjectOrderBy = useAppStore((s) => s.setProjectOrderBy)
  const projectOrderLabel =
    PROJECT_ORDER_OPTIONS.find((opt) => opt.id === projectOrderBy)?.label ?? 'Manual'
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <span className="flex flex-1 items-center justify-between">
          <span>
            {translate(
              'auto.components.sidebar.SidebarWorkspaceOptionsMenu.09faabd875',
              'Project order'
            )}
          </span>
          <span className="text-[11px] font-medium text-muted-foreground">{projectOrderLabel}</span>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="w-44"
        data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
      >
        <DropdownMenuRadioGroup
          value={projectOrderBy}
          onValueChange={(value) => {
            const next = PROJECT_ORDER_OPTIONS.find((opt) => opt.id === value)
            if (next) {
              setProjectOrderBy(next.id)
            }
          }}
        >
          {PROJECT_ORDER_OPTIONS.map((opt) => (
            <Tooltip key={opt.id}>
              <TooltipTrigger asChild>
                <DropdownMenuRadioItem
                  value={opt.id}
                  // Keep the menu open so people can compare order modes.
                  onSelect={(e) => e.preventDefault()}
                >
                  {opt.label}
                </DropdownMenuRadioItem>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={6}>
                {opt.description}
              </TooltipContent>
            </Tooltip>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** One desktop control per shared option; a new option fails to compile until it has one. */
const OPTION_ITEMS: Record<WorkspaceViewOptionKey, ComponentType<OptionItemProps>> = {
  hosts: HostsOptionItem,
  projects: ProjectsOptionItem,
  tags: ({ editor, preserveWorkspaceBoardOpen }) => (
    <TagsFilterMenuItem editor={editor} preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen} />
  ),
  groupBy: GroupByOptionItem,
  sortBy: SortByOptionItem,
  projectOrderBy: ProjectOrderOptionItem,
  cardLayout: WorktreeCardLayoutMenuItem,
  cardProperties: WorktreeCardPropertiesMenuItem,
  cardDisplay: WorktreeCardDisplayMenuItem,
  hideSleepingWorkspaces: ({ editor, activityFiltersLocked }) => (
    <WorkspaceActivityOptionRow editor={editor} activityFiltersLocked={activityFiltersLocked} />
  ),
  alwaysShowDefaultBranchWorkspace: ({ editor }) => (
    <WorkspaceFilterOptionRow optionKey="alwaysShowDefaultBranchWorkspace" editor={editor} />
  ),
  hideDefaultBranchWorkspace: ({ editor, activityFiltersLocked }) => (
    <>
      <ActivityFiltersLock locked={activityFiltersLocked}>
        <WorkspaceReviewFilterRows editor={editor} />
      </ActivityFiltersLock>
      <WorkspaceFilterOptionRow optionKey="hideDefaultBranchWorkspace" editor={editor} />
    </>
  ),
  hideAutomationGeneratedWorkspaces: ({ editor }) => (
    <WorkspaceFilterOptionRow optionKey="hideAutomationGeneratedWorkspaces" editor={editor} />
  ),
  hideCliCreatedWorkspaces: ({ editor }) => (
    <WorkspaceFilterOptionRow optionKey="hideCliCreatedWorkspaces" editor={editor} />
  ),
  hideWorkspacesFromOtherDevices: ({ editor }) => (
    <WorkspaceFilterOptionRow optionKey="hideWorkspacesFromOtherDevices" editor={editor} />
  ),
  hideDetachedHeadWorkspaces: ({ editor }) => (
    <WorkspaceFilterOptionRow optionKey="hideDetachedHeadWorkspaces" editor={editor} />
  )
}

function SectionHeading({ section }: { section: WorkspaceViewSection }): JSX.Element | null {
  switch (section) {
    case 'show':
      return (
        <DropdownMenuLabel>
          {translate('auto.components.sidebar.SidebarWorkspaceOptionsMenu.showSection', 'Show')}
        </DropdownMenuLabel>
      )
    case 'group':
      return (
        <DropdownMenuLabel>
          {translate('auto.components.sidebar.SidebarWorkspaceOptionsMenu.dc0bb670bc', 'Group by')}
        </DropdownMenuLabel>
      )
    case 'arrange':
      return null
    case 'filters':
      return (
        <div className="flex items-center justify-between px-2 py-1">
          <span className="text-[11px] font-semibold text-muted-foreground">
            {translate(
              'auto.components.sidebar.SidebarWorkspaceFilterSection.82594419ba',
              'Filters'
            )}
          </span>
        </div>
      )
  }
}

function ArchivedFilterRow({
  editor,
  locked
}: {
  editor: WorkspaceViewEditor
  locked: boolean
}): JSX.Element {
  return (
    <ActivityFiltersLock locked={locked}>
      <FilterToggleRow
        icon={<Archive className="size-3.5" />}
        label={translate('auto.components.sidebar.SidebarFilterMenu.hideArchived', 'Hide archived')}
        checked={editor.activityFilters.hideArchivedWorkspaces}
        onChange={(hide) => editor.patchActivityFilters({ hideArchivedWorkspaces: hide })}
      />
    </ActivityFiltersLock>
  )
}

function ClearFiltersRow({ editor }: { editor: WorkspaceViewEditor }): JSX.Element {
  const hasFilters =
    activeWorkspaceRowFilterKeys(editor.filters).length > 0 ||
    isWorkspaceViewActivityFiltersActive(editor.activityFilters)
  return (
    <div className="px-1 pt-1">
      <DropdownMenuItem
        disabled={!hasFilters}
        onSelect={() => clearWindowViewFilters(editor.view)}
        data-clear-filters=""
      >
        <span className="flex flex-1 items-center justify-between gap-3">
          <span>
            {translate('auto.components.sidebar.SidebarFilterMenu.clear', 'Clear filters')}
          </span>
          <DropdownMenuShortcut>
            {translate('auto.components.sidebar.SidebarFilterMenu.clearShortcut', 'Esc')}
          </DropdownMenuShortcut>
        </span>
      </DropdownMenuItem>
    </div>
  )
}

function SaveAsViewRow({ editor }: { editor: WorkspaceViewEditor }): JSX.Element {
  const openSaveDialog = useSaveViewDialogStore((s) => s.setOpen)
  return (
    <DropdownMenuItem disabled={editor.disabled} onSelect={() => openSaveDialog(true)}>
      {translate('auto.components.sidebar.SidebarDisplayMenu.saveAsView', 'Save as view…')}
    </DropdownMenuItem>
  )
}

/** The Display menu shapes the list (show, group, arrange); the Filter menu narrows it. */
export function WorkspaceOptionsMenuItems({
  menu,
  editor,
  preserveWorkspaceBoardOpen = false
}: {
  menu: WorkspaceViewMenu
  editor: WorkspaceViewEditor
  preserveWorkspaceBoardOpen?: boolean
}): JSX.Element {
  const repoCount = useAppStore((s) => s.repos.length)
  const newCardStyle = useAppStore((s) => s.settings?.experimentalNewWorktreeCardStyle === true)
  const runtimeEnvironmentCount = useAppStore((s) => s.runtimeEnvironments.length)
  const runtimeEnvironmentCatalogHydrated = useAppStore((s) => s.runtimeEnvironmentCatalogHydrated)
  const { hostOptions } = useSidebarHostScopeOptions()
  const hostSupportsViewActivityFilters = useHostSupportsViewActivityFilters()
  const activityFiltersLocked = !hostSupportsViewActivityFilters && editor.view.kind === 'saved'
  const sections = getShownWorkspaceViewSections(
    {
      groupBy: editor.groupBy,
      hideSleepingWorkspaces: editor.filters.hideSleepingWorkspaces,
      hideWorkspacesFromOtherDevices: editor.filters.hideWorkspacesFromOtherDevices,
      newCardStyle,
      hasRemoteHosts: shouldShowHostScopeControls(hostOptions),
      projectCount: repoCount,
      mayHaveServerHosts: !runtimeEnvironmentCatalogHydrated || runtimeEnvironmentCount > 0
    },
    menu
  )

  return (
    <>
      <DropdownMenuLabel className="pb-0 text-sm text-foreground">
        {menu === 'display'
          ? translate('auto.components.sidebar.SidebarDisplayMenu.title', 'Display')
          : translate('auto.components.sidebar.SidebarFilterMenu.title', 'Filter')}
      </DropdownMenuLabel>
      {menu === 'filter' && activityFiltersLocked ? (
        <p className="px-2 py-1 text-[11px] text-muted-foreground">
          {translate(
            'auto.components.sidebar.SidebarFilterMenu.updateHostForViewFilters',
            'Update the host to save these filters in a view'
          )}
        </p>
      ) : null}
      {sections.map(({ section, options }, index) => (
        <Fragment key={section}>
          {index > 0 && <DropdownMenuSeparator />}
          <SectionHeading section={section} />
          {options.map((option) => {
            const OptionItem = OPTION_ITEMS[option.key]
            return (
              <OptionItem
                key={option.key}
                preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
                hostOptions={hostOptions}
                editor={editor}
                activityFiltersLocked={activityFiltersLocked}
              />
            )
          })}
          {section === 'filters' ? (
            <ArchivedFilterRow editor={editor} locked={activityFiltersLocked} />
          ) : null}
        </Fragment>
      ))}
      <DropdownMenuSeparator />
      {menu === 'display' ? <SaveAsViewRow editor={editor} /> : <ClearFiltersRow editor={editor} />}
    </>
  )
}
