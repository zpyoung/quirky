import { useMemo } from 'react'
import { QUIRKY_SIDEBAR_INPUTS_IS_MAIN } from '../../../src/shared/sidebar-inputs-switch'
import { buildSidebarFeedRows } from '../../../src/shared/sidebar-list/sidebar-feed-rows'
import { indexHiddenProjects } from '../../../src/shared/hidden-projects'
import { repoIconFeedKey } from '../../../src/shared/sidebar-list/repo-icon-data-urls-contract'
import type { SidebarViewSection } from '../../../src/shared/sidebar-list/view-section-rows'
import type { ProjectOrderBy } from '../../../src/shared/ui-chrome-types'
import type { RpcClient } from '../transport/rpc-client'
import { buildProjectSectionCatalog } from '../worktree/project-section-catalog'
import { resolveMobileViewSections } from '../worktree/mobile-view-sections'
import { useWorkspaceSections } from '../worktree/use-workspace-sections'
import { buildFilterRepos, type WorkspaceSectionRepo } from '../worktree/workspace-filter-repos'
import type { Section, SectionRepo, Worktree } from '../worktree/workspace-list-types'
import { BUILTIN_NEEDS_YOU_VIEW_ID } from '../../../src/shared/workspace-view/workspace-view-ui'
import { narrowSectionsToNeedsYou } from '../worktree/phone-needs-you'
import { rowFiltersForView } from '../worktree/workspace-view-settings'
import { buildSidebarFeedCatalog } from '../../../src/shared/sidebar-list/sidebar-feed-catalog'
import { buildHostFeedView } from './host-sidebar-feed-inputs'
import { buildHostFeedSections, buildPreFeedSections } from './host-sidebar-feed-sections'
import { useHostRepoIconDataUrls } from './use-host-repo-icon-data-urls'
import type { HostSidebarFeed } from './use-host-sidebar-feed'
import type { HostScreenState } from './use-host-screen-state'

export type HostListSectionsInputs = {
  client: RpcClient | null
  /** Null in a build that lists without the feed. */
  feed: HostSidebarFeed | null
  /** The rows worktree.ps and the desktop's server lists served, with display state applied. */
  displayWorktrees: Worktree[]
  /** The desktop's platform, which names its own host; never the phone's. */
  hostPlatform: NodeJS.Platform | null
  state: HostScreenState
}

export type HostListSections = {
  sections: Section[]
  /** Each section before collapse; a feed-built section carries its own count instead. */
  rawSections: Section[]
  uniqueRepos: WorkspaceSectionRepo[]
  /** Each row's repo by id, as the desktop's cards look theirs up for colour and icon. */
  repoById: ReadonlyMap<string, SectionRepo>
  collapsedGroups: Set<string>
  /** The desktop's value once read; the served catalog's (or the default) before. */
  projectOrderBy: ProjectOrderBy
}

function useCollapsedGroups(state: HostScreenState): Set<string> {
  return useMemo(() => new Set(state.view.collapsedGroups), [state.view.collapsedGroups])
}

function useFilterRepos(
  catalogRepos: readonly SectionRepo[],
  displayWorktrees: Worktree[]
): WorkspaceSectionRepo[] {
  return useMemo(
    () => buildFilterRepos(catalogRepos, displayWorktrees),
    [catalogRepos, displayWorktrees]
  )
}

function useViewSections({
  displayWorktrees,
  state
}: HostListSectionsInputs): readonly SidebarViewSection[] {
  return useMemo(
    () => resolveMobileViewSections(state.view, displayWorktrees, state.repoHostIdByRepoId),
    [state.view, displayWorktrees, state.repoHostIdByRepoId]
  )
}

/** The phone's own list rules, for a page built without the feed. */
function useLegacyHostListSections(inputs: HostListSectionsInputs): HostListSections {
  const { displayWorktrees, state } = inputs
  const viewSections = useViewSections(inputs)
  const projectCatalog = useMemo(
    () =>
      buildProjectSectionCatalog(
        state.servedProjectSections,
        state.desktopRepos,
        state.view.filters.visibleHostIds,
        state.view.projectOrderBy
      ),
    [
      state.servedProjectSections,
      state.desktopRepos,
      state.view.filters.visibleHostIds,
      state.view.projectOrderBy
    ]
  )
  const collapsedGroups = useCollapsedGroups(state)
  const rowFilters = useMemo(() => rowFiltersForView(state.view), [state.view])
  const sectionsResult = useWorkspaceSections({
    displayWorktrees,
    sortMode: state.view.sortBy,
    filters: rowFilters,
    search: state.search,
    groupMode: state.view.groupBy,
    pinnedIds: state.pinnedIds,
    showPinnedInGroups: state.showPinnedInGroups,
    projectCatalog,
    filterCatalogRepos: state.servedProjectSections?.repos ?? state.desktopRepos,
    collapsedGroups,
    workspaceStatuses: state.view.workspaceStatuses,
    repoHostIdByRepoId: state.repoHostIdByRepoId,
    viewSections
  })
  return { ...sectionsResult, collapsedGroups, projectOrderBy: projectCatalog.projectOrderBy }
}

const NO_SECTIONS: Section[] = []

/** The desktop sidebar's own list, built by the shared builder from the host's feed. */
function useFeedHostListSections(inputs: HostListSectionsInputs): HostListSections {
  const { client, feed, displayWorktrees, hostPlatform, state } = inputs
  const viewSections = useViewSections(inputs)
  const collapsedGroups = useCollapsedGroups(state)
  const domains = feed?.kind === 'ready' ? feed.domains : null
  // The catalog installed with the rows; a desktop that predates it answers mobileRelay.projectSections.
  const served = domains?.projectCatalog ?? state.servedProjectSections
  const uniqueRepos = useFilterRepos(served?.repos ?? state.desktopRepos, displayWorktrees)
  const projectOrderBy = state.view.projectOrderBy ?? served?.projectOrderBy ?? 'manual'
  const catalog = useMemo(
    () => buildSidebarFeedCatalog(served, state.desktopRepos, state.hostProjectGroups),
    [served, state.desktopRepos, state.hostProjectGroups]
  )
  const view = useMemo(
    () =>
      buildHostFeedView({
        view: state.view,
        projectOrderBy,
        desktop: domains?.desktop ?? null,
        hostPlatform
      }),
    [state.view, projectOrderBy, domains, hostPlatform]
  )
  const built = useMemo(
    () => (domains ? buildSidebarFeedRows(domains, catalog, view, { viewSections }) : null),
    [domains, catalog, view, viewSections]
  )
  const loading = feed?.kind === 'loading'
  const sections = useMemo(
    () =>
      built
        ? buildHostFeedSections({
            rows: built.sectionRows,
            activeRowKeys: built.activeRowKeys,
            liveRows: displayWorktrees,
            repoHostIdByRepoId: state.repoHostIdByRepoId,
            search: state.search
          })
        : loading
          ? buildPreFeedSections({
              rows: displayWorktrees,
              view: state.view,
              search: state.search,
              repoHostIdByRepoId: state.repoHostIdByRepoId,
              hiddenProjects: indexHiddenProjects(catalog.repos, view.defaultHostId)
            })
          : NO_SECTIONS,
    [
      built,
      loading,
      displayWorktrees,
      state.view,
      state.repoHostIdByRepoId,
      state.search,
      catalog.repos,
      view.defaultHostId
    ]
  )

  const iconIds = useMemo(() => [...new Set(domains?.repoIcons.values() ?? [])], [domains])
  const iconDataUrls = useHostRepoIconDataUrls(client, iconIds)
  const repoById = useMemo(() => {
    // The desktop's repo.list still carries uploads, which the served catalog withholds.
    const hostIcons = new Map(
      state.desktopRepos.map((repo) => [repoIconFeedKey(repo), repo.repoIcon])
    )
    const repos = served?.repos ?? state.desktopRepos
    return new Map(
      repos.map((repo) => {
        const key = repoIconFeedKey(repo)
        const iconId = domains?.repoIcons.get(key)
        const dataUrl = iconId ? iconDataUrls.get(iconId) : undefined
        const repoIcon = dataUrl
          ? { type: 'image', src: dataUrl }
          : (repo.repoIcon ?? hostIcons.get(key))
        return [repo.id, { ...repo, repoIcon }]
      })
    )
  }, [served, state.desktopRepos, domains, iconDataUrls])

  return { sections, rawSections: sections, uniqueRepos, repoById, collapsedGroups, projectOrderBy }
}

/** Switch point: the list comes from the host's sidebar feed, or the phone builds it itself. */
const useBaseHostListSections = QUIRKY_SIDEBAR_INPUTS_IS_MAIN
  ? useFeedHostListSections
  : useLegacyHostListSections

/** The base list, cut to the rows that need the user while this phone shows Needs you. */
export function useHostListSections(inputs: HostListSectionsInputs): HostListSections {
  const base = useBaseHostListSections(inputs)
  const showsNeedsYou = inputs.state.view.activeViewId === BUILTIN_NEEDS_YOU_VIEW_ID
  const sections = useMemo(
    () => (showsNeedsYou ? narrowSectionsToNeedsYou(base.sections) : base.sections),
    [base.sections, showsNeedsYou]
  )
  const rawSections = useMemo(
    () => (showsNeedsYou ? narrowSectionsToNeedsYou(base.rawSections) : base.rawSections),
    [base.rawSections, showsNeedsYou]
  )
  return showsNeedsYou ? { ...base, sections, rawSections } : base
}
