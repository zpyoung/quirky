import { useRef, useState, type ComponentProps } from 'react'
import { JiraConnectDialog } from '@/components/jira-connect-dialog'
import { TaskPageJiraListContent } from '@/components/task-page/jira/Content'
import { TaskPageJiraFilters } from '@/components/task-page/jira/Filters'
import { TaskPageJiraIssueDialog } from '@/components/task-page/jira/IssueDialog'
import { TaskPageSourceBar } from '@/components/task-page/SourceBar'
import { defaultJiraListColumnIds, visibleJiraListColumns } from '@/components/jira-list-columns'
import { sortJiraIssues, type JiraIssueSortColumn } from '@/components/jira-issue-sorter'
import { getJiraStatusCatalogScopeKey } from '@/components/task-page-jira-status-catalog'
import { createTaskPageJiraLoadFailureState } from '@/components/task-page-jira-load-state'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import {
  matchesJiraProject,
  type JiraProjectReference
} from '../../../src/shared/jira-project-reference'
import type { JiraSavedFilter } from '../../../src/shared/jira-saved-filters'
import type { JiraFavouriteFilter } from '../../../src/shared/jira-favourite-filters'
import type { JiraIssue, JiraIssueFilter } from '../../../src/shared/jira-types'
import type { StoryEnvironment } from '../environment'
import {
  createJiraSession,
  jiraLocalTarget,
  jiraProjects,
  jiraSampleIssues,
  jiraSource,
  jiraStatus,
  jiraStatuses,
  jiraStatusOrder,
  useJiraCreationFixture,
  useJiraStoryBridge
} from './jira-data'

export type BrowseState =
  | 'list'
  | 'scope'
  | 'search'
  | 'fallback'
  | 'linked'
  | 'status'
  | 'saved'
  | 'saved-empty'
  | 'saved-failure'
  | 'favourites'
  | 'empty'
  | 'failure'
  | 'permission'
  | 'loading'
  | 'disconnected'
type JiraBrowseModel = ComponentProps<typeof TaskPageSourceBar>['model'] &
  ComponentProps<typeof TaskPageJiraFilters>['model'] &
  ComponentProps<typeof TaskPageJiraListContent>['model'] &
  ComponentProps<typeof TaskPageJiraIssueDialog>['model']

function unsupportedSourceAction(): never {
  throw new Error('The Jira preview only mounts the Jira task source.')
}

export const savedFilter = {
  id: 'sprint-review',
  name: 'Importer review',
  jql: 'project = ATLAS AND status = "In Progress"'
} satisfies JiraSavedFilter
const favourite: JiraFavouriteFilter = {
  ...savedFilter,
  id: '110',
  name: 'Atlas importer',
  siteId: jiraProjects[0].siteId
}
const scopeKey = 'storybook-jira-browse'
const presets = Object.values({
  all: { id: 'all', label: 'All issues' },
  assigned: { id: 'assigned', label: 'Assigned to me' },
  reported: { id: 'reported', label: 'Reported by me' },
  done: { id: 'done', label: 'Done' }
} satisfies {
  [Id in JiraIssueFilter]: JiraBrowseModel['jiraPresets'][number] & { id: Id }
})

function failureFor(state: BrowseState, environment: StoryEnvironment) {
  if (state === 'permission') {
    return createTaskPageJiraLoadFailureState(
      new Error('Forbidden: Browse Projects permission is required.')
    ).error
  }
  if (state === 'failure' || environment.data === 'error') {
    return createTaskPageJiraLoadFailureState(new Error('Jira returned Service Unavailable.')).error
  }
  if (environment.connection === 'offline') {
    return createTaskPageJiraLoadFailureState(new Error('Network unavailable.')).error
  }
  return null
}

export function JiraBrowse({
  state,
  environment
}: {
  state: BrowseState
  environment: StoryEnvironment
}) {
  const [issues, setIssues] = useState(() => jiraSampleIssues(environment))
  const [session] = useState(() => createJiraSession(issues))
  const ready = useJiraStoryBridge(session)
  const startQuery =
    state === 'empty'
      ? 'unmatched draft'
      : state === 'search'
        ? 'importer'
        : state === 'fallback'
          ? 'status = importer'
          : state === 'saved'
            ? savedFilter.jql
            : ''
  const [query, setQuery] = useState(startQuery)
  const [applied, setApplied] = useState(startQuery)
  const [site, setSite] = useState(state === 'favourites' ? favourite.siteId : 'all')
  const [project, setProject] = useState<JiraProjectReference | null>(null)
  const [preset, setPreset] = useState<JiraIssueFilter>('all')
  const [statuses, setStatuses] = useState<string[]>(state === 'status' ? ['In Progress'] : [])
  const [sprint, setSprint] = useState(false)
  const [hasWorkspace, setHasWorkspace] = useState(state === 'linked')
  const [mode, setMode] = useState<'list' | 'board'>('list')
  const [selected, setSelected] = useState<JiraIssue | null>(null)
  const [columns, setColumns] = useState(defaultJiraListColumnIds)
  const [sort, setSort] = useState<{ column: JiraIssueSortColumn; direction: 'asc' | 'desc' }>({
    column: 'status',
    direction: 'asc'
  })
  const [filters, setFilters] = useState<JiraSavedFilter[]>(
    state === 'saved-empty' ? [] : [savedFilter]
  )
  const [activeFilter, setActiveFilter] = useState<string | null>(
    state === 'saved' ? savedFilter.id : null
  )
  const [activeFavourite, setActiveFavourite] = useState<JiraFavouriteFilter | null>(null)
  const [savedFailure, setSavedFailure] = useState(state === 'saved-failure')
  const [error, setError] = useState(() => failureFor(state, environment))
  const [details, setDetails] = useState(false)
  const [loading, setLoading] = useState(
    state === 'loading' || environment.connection === 'reconnecting'
  )
  const [connected, setConnected] = useState(state !== 'disconnected')
  const [connectOpen, setConnectOpen] = useState(false)
  const [hidden, setHidden] = useState(false)
  const taskSourceManuallyChangedRef = useRef(false)
  const creation = useJiraCreationFixture({
    state: 'closed',
    onCreate: () => setIssues(session.issues())
  })
  const projects = jiraProjects.filter(({ siteId }) => site === 'all' || siteId === site)
  const filtered =
    error || loading || hasWorkspace
      ? []
      : issues.filter((issue) => {
          if (
            (site !== 'all' && issue.siteId !== site) ||
            (project && !matchesJiraProject(issue.project, project))
          ) {
            return false
          }
          if (applied === savedFilter.jql) {
            return issue.project.key === 'ATLAS' && issue.status.id === 'working'
          }
          if (applied) {
            const term = applied === 'status = importer' ? 'importer' : applied.toLowerCase()
            return `${issue.key} ${issue.title}`.toLowerCase().includes(term)
          }
          return (
            (!sprint || Boolean(issue.sprint)) &&
            (!statuses.length || statuses.includes(issue.status.name)) &&
            (preset !== 'assigned' || Boolean(issue.assignee)) &&
            (preset !== 'reported' || Boolean(issue.reporter)) &&
            (preset !== 'done' || issue.status.categoryKey === 'done')
          )
        })
  const refresh = () => {
    setIssues(session.issues())
    setError(null)
    setDetails(false)
    setLoading(false)
  }
  const model: JiraBrowseModel = {
    ...creation,
    newJiraIssueSummaryAvailable: false,
    jiraIssueCreationSource: jiraSource,
    sortedAvailableJiraProjects: projects,
    taskSource: 'jira',
    taskSourceContextSummary: { label: 'Jira', title: 'Jira' },
    taskSourceAvailabilityNoticeByProvider: {},
    visibleSourceOptions: [],
    taskSourceManuallyChangedRef,
    openTaskPage: unsupportedSourceAction,
    updateSettings: unsupportedSourceAction,
    closeTaskPage: () => setHidden(true),
    githubMode: 'items',
    activeGithubTaskKind: 'issues',
    displayedGitHubSourceState: [],
    githubSourcePreferenceSaving: false,
    selectedRepos: [],
    taskSourceRepoContexts: [],
    taskSourceHostAvailability: [],
    hostRegistryById: new Map(),
    hostLabelById: new Map(),
    linearConnected: false,
    linearWorkspaces: [],
    selectedLinearWorkspaceId: 'all',
    defaultLinearTeamSelection: null,
    linearTeamSelection: new Set(),
    linearTeamOptions: [],
    selectedLinearTeamForExternalLink: null,
    setLinearConnectOpen: unsupportedSourceAction,
    handleLinearWorkspaceChange: unsupportedSourceAction,
    handleLinearTeamSelectionChange: unsupportedSourceAction,
    handleLinearScopeOpen: unsupportedSourceAction,
    jiraConnected: connected,
    jiraStatusReady: true,
    jiraSites: jiraStatus.sites,
    selectedJiraSiteId: site,
    selectJiraSite: async (next: string) => {
      setSite(next)
      setProject(null)
      setActiveFavourite(null)
      if (activeFavourite) {
        setQuery('')
        setApplied('')
      }
      refresh()
    },
    setSelectedJiraIssueKey: () => setSelected(null),
    setSelectedJiraIssueFallback: () => setSelected(null),
    setJiraIssues: () => {},
    setJiraLoading: setLoading,
    setJiraError: setError,
    jiraStatus,
    jiraTaskSourceContext: jiraSource,
    jiraTaskSourceScopeKey: scopeKey,
    accountBackedTaskSourceHostId: LOCAL_EXECUTION_HOST_ID,
    jiraDetailSourceContext: jiraSource,
    jiraHasWorkspace: hasWorkspace,
    setJiraHasWorkspace: setHasWorkspace,
    getJiraIssueWorkspaces: () => [],
    hideTaskSource: () => setHidden(true),
    closeTaskDetailPage: () => setSelected(null),
    selectedJiraIssue: selected,
    openJiraDetailPage: setSelected,
    jiraIssues: loading ? [] : issues,
    jiraLoading: loading,
    jiraError: error,
    jiraErrorDetailsOpen: details,
    setJiraErrorDetailsOpen: setDetails,
    jiraJqlRejection:
      !error && applied === 'status = importer'
        ? { reason: 'Status “importer” does not exist.', likelyTypo: true }
        : null,
    jiraOrderBy: sort.column,
    jiraOrderDirection: sort.direction,
    handleJiraSort: (column: JiraIssueSortColumn) =>
      setSort((previous) => ({
        column,
        direction: previous.column === column && previous.direction === 'asc' ? 'desc' : 'asc'
      })),
    jiraColumnIds: columns,
    jiraColumns: visibleJiraListColumns(columns),
    toggleJiraColumn: (id: JiraIssueSortColumn) =>
      setColumns((previous) => {
        const next = new Set(previous)
        if (next.has(id)) {
          next.delete(id)
        } else {
          next.add(id)
        }
        return next
      }),
    displayedJiraIssues: filtered,
    displayedJiraStatusOrder: jiraStatusOrder,
    displayedJiraProjectScope: null,
    sortedJiraIssues: sortJiraIssues(filtered, sort.column, sort.direction),
    setJiraConnectOpen: setConnectOpen,
    handleUseJiraItem: setSelected,
    jiraViewMode: mode,
    setJiraViewMode: setMode,
    jiraCurrentSprint: sprint,
    setJiraCurrentSprint: setSprint,
    setJiraRefreshNonce: refresh,
    jiraSavedFilters: filters,
    jiraActiveSavedFilterId: activeFilter,
    jiraSavedFiltersReady: !savedFailure,
    jiraSavedFiltersLoading: false,
    jiraSavedFiltersPending: false,
    jiraSavedFiltersError: savedFailure ? 'Could not load saved Jira filters.' : null,
    retryJiraSavedFilters: () => setSavedFailure(false),
    applyJiraSavedFilter: async (filter: JiraSavedFilter) => {
      setActiveFilter(filter.id)
      setQuery(filter.jql)
      setApplied(filter.jql)
      return true
    },
    createJiraSavedFilter: async (filter: Omit<JiraSavedFilter, 'id'>) => {
      setFilters((previous) => [...previous, { ...filter, id: filter.name }])
    },
    updateJiraSavedFilter: async (id: string, filter: Omit<JiraSavedFilter, 'id'>) => {
      setFilters((previous) =>
        previous.map((entry) => (entry.id === id ? { ...filter, id } : entry))
      )
      if (activeFilter === id) {
        setQuery(filter.jql)
        setApplied(filter.jql)
      }
    },
    deleteJiraSavedFilter: async (id: string) => {
      setFilters((previous) => previous.filter((entry) => entry.id !== id))
      if (activeFilter === id) {
        setActiveFilter(null)
        setQuery('')
        setApplied('')
      }
    },
    clearJiraSavedFilterSelection: async () => {
      setActiveFilter(null)
      setActiveFavourite(null)
      return true
    },
    setTaskResumeState: () => {},
    jiraPresets: presets,
    jiraSearchInput: query,
    setJiraSearchInput: setQuery,
    setAppliedJiraSearch: setApplied,
    activeJiraPreset: preset,
    setActiveJiraPreset: setPreset,
    jiraProjectsLoading: false,
    jiraProjectFilter: project,
    setJiraProjectFilter: setProject,
    jiraFavouriteFiltersEnabled: site !== 'all',
    jiraFavouriteFilters: site === favourite.siteId ? [favourite] : [],
    jiraFavouriteFilter: activeFavourite,
    jiraFavouriteFiltersLoading: false,
    jiraFavouriteFiltersPending: false,
    jiraFavouriteFiltersUnsupported: false,
    jiraFavouriteFiltersTruncated: false,
    jiraFavouriteFiltersError: null,
    loadJiraFavouriteFilters: () => {},
    retryJiraFavouriteFilters: refresh,
    applyJiraFavouriteFilter: async (filter: JiraFavouriteFilter) => {
      setActiveFilter(null)
      setActiveFavourite(filter)
      setQuery(filter.jql)
      setApplied(filter.jql)
      setHasWorkspace(false)
      return true
    },
    clearJiraFavouriteFilter: () => {
      setActiveFavourite(null)
      setQuery('')
      setApplied('')
    },
    selectedJiraStatuses: statuses,
    selectJiraStatuses: async (next: string[]) => setStatuses(next),
    jiraQuickFiltersReady: true,
    jiraQuickFiltersPending: false,
    jiraQuickFiltersLoading: false,
    jiraQuickFiltersError: null,
    retryJiraQuickFilters: refresh,
    jiraStatusCatalog: {
      scopeKey: getJiraStatusCatalogScopeKey(scopeKey, site, preset, project),
      items: jiraStatuses
    }
  }
  if (!ready || hidden) {
    return null
  }
  return (
    <div className="flex h-[min(80vh,680px)] flex-col gap-2 p-4">
      <TaskPageSourceBar model={model} />
      {connected ? <TaskPageJiraFilters model={model} /> : null}
      <TaskPageJiraListContent model={model} />
      <TaskPageJiraIssueDialog model={model} />
      <JiraConnectDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        onConnected={() => setConnected(true)}
        target={jiraLocalTarget}
      />
    </div>
  )
}
