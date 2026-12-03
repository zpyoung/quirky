// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../shared/workspace-view/workspace-row-filters'
import {
  DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  type WorkspaceViewActivityFilters
} from '../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import type { WorkspaceViewEditor } from './workspace-views/use-workspace-view-editor'
import {
  WORKSPACE_GROUP_BY_CHOICES,
  WORKSPACE_VIEW_OPTIONS,
  WORKSPACE_VIEW_SECTION_LABELS,
  getShownWorkspaceViewSections,
  type WorkspaceViewOptionContext,
  type WorkspaceViewOptionKey
} from '../../../../shared/workspace-view/workspace-view-options'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {}
  const hostOptions: { id: string }[] = []
  return { state, hostOptions, hostSupportsViewActivityFilters: true }
})

vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector(mocks.state),
    { getState: () => mocks.state }
  )
}))

vi.mock('@/store/slices/ui/ui-update-host-compat', () => ({
  useHostSupportsViewActivityFilters: () => mocks.hostSupportsViewActivityFilters
}))
vi.mock('./use-sidebar-host-scope-options', () => ({
  useSidebarHostScopeOptions: () => ({ hostOptions: mocks.hostOptions, hostScopeOptions: [] })
}))
vi.mock('./sidebar-host-options', () => ({
  shouldShowHostScopeControls: (hosts: { id: string }[]) => hosts.some((h) => h.id !== 'local'),
  getSidebarHostVisibilityLabel: () => 'All hosts'
}))
vi.mock('./SidebarHostScopeMenuSection', () => ({
  SidebarHostScopeMenuSection: () => <div data-option="hosts">Hosts</div>
}))
vi.mock('./SidebarRepositoryFilterSection', () => ({
  default: () => <div data-option="projects">Projects</div>
}))
vi.mock('./worktree-tags/TagsFilterMenuItem', () => ({
  TagsFilterMenuItem: () => <div data-option="tags">Tags</div>
}))
vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: () => null
}))
vi.mock('@/components/ui/dropdown-menu', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  return {
    DropdownMenuCheckboxItem: Pass,
    DropdownMenuLabel: Pass,
    DropdownMenuRadioGroup: Pass,
    DropdownMenuRadioItem: Pass,
    DropdownMenuSeparator: () => <hr />,
    DropdownMenuShortcut: Pass,
    DropdownMenuSub: Pass,
    DropdownMenuSubContent: () => null,
    DropdownMenuSubTrigger: Pass,
    DropdownMenuItem: Pass
  }
})

import { WorkspaceOptionsMenuItems } from './workspace-options-menu-items'

const BASE_CONTEXT: WorkspaceViewOptionContext = {
  groupBy: 'none',
  hideSleepingWorkspaces: false,
  hideWorkspacesFromOtherDevices: false,
  newCardStyle: false,
  hasRemoteHosts: false,
  projectCount: 1,
  mayHaveServerHosts: false
}

function editorFor(
  context: WorkspaceViewOptionContext,
  overrides: {
    kind?: 'all' | 'saved'
    activityFilters?: WorkspaceViewActivityFilters
    patchActivityFilters?: WorkspaceViewEditor['patchActivityFilters']
  } = {}
): WorkspaceViewEditor {
  const noop = vi.fn()
  const activityFilters = overrides.activityFilters ?? DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS
  const filters = {
    ...NO_WORKSPACE_ROW_FILTERS,
    hideSleepingWorkspaces: context.hideSleepingWorkspaces,
    hideWorkspacesFromOtherDevices: context.hideWorkspacesFromOtherDevices
  }
  return {
    view: {
      viewId: overrides.kind === 'saved' ? 'view-1' : 'all',
      kind: overrides.kind ?? 'all',
      filters,
      groupBy: context.groupBy,
      sortBy: 'name',
      activityFilters,
      isChanged: false,
      canSave: false,
      deletedTags: [],
      persisted: {
        filters,
        groupBy: context.groupBy,
        sortBy: 'name',
        activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS
      }
    },
    disabled: false,
    filters,
    activityFilters,
    groupBy: context.groupBy,
    sortBy: 'name',
    patchFilters: noop,
    patchActivityFilters: overrides.patchActivityFilters ?? noop,
    setGroupBy: noop,
    setSortBy: noop
  }
}

function renderMenus(
  context: WorkspaceViewOptionContext,
  editor: WorkspaceViewEditor = editorFor(context)
): void {
  act(() =>
    root.render(
      <>
        <WorkspaceOptionsMenuItems menu="display" editor={editor} />
        <WorkspaceOptionsMenuItems menu="filter" editor={editor} />
      </>
    )
  )
}

function setState(context: WorkspaceViewOptionContext, catalogHydrated = true): void {
  mocks.hostOptions = context.hasRemoteHosts ? [{ id: 'local' }, { id: 'ssh:box' }] : []
  const noop = vi.fn()
  mocks.state = {
    repos: Array.from({ length: context.projectCount }, (_, i) => ({ id: `repo-${i}` })),
    groupBy: context.groupBy,
    setGroupBy: noop,
    sortBy: 'name',
    setSortBy: noop,
    projectOrderBy: 'manual',
    setProjectOrderBy: noop,
    showSleepingWorkspaces: !context.hideSleepingWorkspaces,
    setShowSleepingWorkspaces: noop,
    alwaysShowDefaultBranchWorkspace: true,
    setAlwaysShowDefaultBranchWorkspace: noop,
    hideDefaultBranchWorkspace: false,
    setHideDefaultBranchWorkspace: noop,
    hideAutomationGeneratedWorkspaces: false,
    setHideAutomationGeneratedWorkspaces: noop,
    hideCliCreatedWorkspaces: false,
    setHideCliCreatedWorkspaces: noop,
    hideDetachedHeadWorkspaces: false,
    setHideDetachedHeadWorkspaces: noop,
    hideWorkspacesFromOtherDevices: context.hideWorkspacesFromOtherDevices,
    setHideWorkspacesFromOtherDevices: noop,
    runtimeEnvironments: context.mayHaveServerHosts ? [{ id: 'server' }] : [],
    runtimeEnvironmentCatalogHydrated: catalogHydrated,
    settings: {
      compactWorktreeCards: false,
      experimentalNewWorktreeCardStyle: context.newCardStyle
    },
    worktreeCardProperties: ['status'],
    setWorktreeCardProperties: noop,
    setWorktreeCardMode: noop,
    agentActivityDisplayMode: 'compact',
    setAgentActivityDisplayMode: noop,
    projectGroups: [],
    visibleWorkspaceHostIds: null,
    setVisibleWorkspaceHostIds: noop,
    setWorkspaceHostScope: noop
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  mocks.hostSupportsViewActivityFilters = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

// Text only that option's own control renders; Group by's heading belongs to the section.
const PROBE: Partial<Record<WorkspaceViewOptionKey, string>> = {
  groupBy: WORKSPACE_GROUP_BY_CHOICES[0].label
}

/** The options whose control the menu rendered, in document order. */
function renderedOptionKeys(): WorkspaceViewOptionKey[] {
  const text = container.textContent ?? ''
  return WORKSPACE_VIEW_OPTIONS.map((option) => ({
    key: option.key,
    at: text.indexOf(PROBE[option.key] ?? option.label)
  }))
    .filter((option) => option.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((option) => option.key)
}

const CONTEXTS: WorkspaceViewOptionContext[] = [
  BASE_CONTEXT,
  {
    ...BASE_CONTEXT,
    groupBy: 'repo',
    hideSleepingWorkspaces: true,
    hasRemoteHosts: true,
    projectCount: 3,
    mayHaveServerHosts: true
  },
  { ...BASE_CONTEXT, newCardStyle: true, hideWorkspacesFromOtherDevices: true }
]

describe('Workspace options menu renders from the shared option list', () => {
  for (const context of CONTEXTS) {
    it(`shows one control per shown option, in order: ${JSON.stringify(context)}`, () => {
      setState(context)
      renderMenus(context)
      const sections = [
        ...getShownWorkspaceViewSections(context, 'display'),
        ...getShownWorkspaceViewSections(context, 'filter')
      ]
      expect(renderedOptionKeys()).toEqual(
        sections.flatMap(({ options }) => options.map((option) => option.key))
      )
      for (const { section } of sections) {
        const heading = WORKSPACE_VIEW_SECTION_LABELS[section]
        if (heading) {
          expect(container.textContent).toContain(heading)
        }
      }
    })
  }

  it('renders every option in some context', () => {
    const everShown = new Set(
      CONTEXTS.flatMap((context) =>
        getShownWorkspaceViewSections(context).flatMap(({ options }) =>
          options.map((option) => option.key)
        )
      )
    )
    expect([...everShown].sort()).toEqual(WORKSPACE_VIEW_OPTIONS.map((o) => o.key).sort())
  })

  it('keeps the other-client filter while the server catalog is still loading', () => {
    setState(BASE_CONTEXT, false)
    renderMenus(BASE_CONTEXT)
    expect(renderedOptionKeys()).toContain('hideWorkspacesFromOtherDevices')
  })
})

describe('Filter menu activity controls follow the window view editor', () => {
  const switchByLabel = (label: string): HTMLButtonElement => {
    const row = [...container.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find(
      (button) => button.textContent?.includes(label)
    )
    if (!row) {
      throw new Error(`no switch labelled ${label}`)
    }
    return row
  }

  it('shows Hide archived from the editor and writes through patchActivityFilters', () => {
    setState(BASE_CONTEXT)
    const patchActivityFilters = vi.fn()
    renderMenus(
      BASE_CONTEXT,
      editorFor(BASE_CONTEXT, {
        activityFilters: {
          ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
          hideArchivedWorkspaces: false
        },
        patchActivityFilters
      })
    )
    const row = switchByLabel('Hide archived')
    expect(row.getAttribute('aria-checked')).toBe('false')
    act(() => row.click())
    expect(patchActivityFilters).toHaveBeenCalledWith({ hideArchivedWorkspaces: true })
  })

  it('writes both review toggles through patchActivityFilters', () => {
    setState(BASE_CONTEXT)
    const patchActivityFilters = vi.fn()
    renderMenus(BASE_CONTEXT, editorFor(BASE_CONTEXT, { patchActivityFilters }))
    act(() => switchByLabel('Hide merged/closed reviews').click())
    act(() => switchByLabel('Hide passing checks').click())
    expect(patchActivityFilters).toHaveBeenNthCalledWith(1, {
      hideCompletedReviewWorkspaces: true
    })
    expect(patchActivityFilters).toHaveBeenNthCalledWith(2, { hidePassingCheckWorkspaces: true })
  })

  it('locks the activity rows and explains why on a saved view the host cannot store', () => {
    setState(BASE_CONTEXT)
    mocks.hostSupportsViewActivityFilters = false
    renderMenus(BASE_CONTEXT, editorFor(BASE_CONTEXT, { kind: 'saved' }))
    for (const label of ['Hide merged/closed reviews', 'Hide passing checks', 'Hide archived']) {
      expect(switchByLabel(label).closest('fieldset')?.disabled).toBe(true)
    }
    expect(container.textContent).toContain('Update the host to save these filters in a view')
  })

  it('leaves All editable when the host lacks the capability', () => {
    setState(BASE_CONTEXT)
    mocks.hostSupportsViewActivityFilters = false
    renderMenus(BASE_CONTEXT)
    expect(container.querySelector('fieldset')).toBeNull()
    expect(container.textContent).not.toContain('Update the host to save these filters')
  })
})
