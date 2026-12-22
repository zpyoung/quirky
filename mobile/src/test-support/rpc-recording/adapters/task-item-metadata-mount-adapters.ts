import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { mountModelHook } from '../model-hook-mount'
import {
  HOSTED_REPO,
  githubDetailPayload,
  GITHUB_ISSUE_ITEM,
  LINEAR_ITEM
} from '../task-item-fixtures'

/** The label/assignee pickers and the Linear team context. */
export function taskItemMetadataMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const load = <T>(file: string): T => modules.load<T>(`mobile/src/tasks/${file}`)
  const itemMetadata: MountAdapter = (context) => {
    const useEffects = load<
      typeof import('../../../tasks/use-mobile-tasks-item-detail-metadata-effects')
    >('use-mobile-tasks-item-detail-metadata-effects.tsx').useMobileTasksItemDetailMetadataEffects
    return mountModelHook(context, {
      useHook: (model) => useEffects(model),
      fixture: {
        actionItem: GITHUB_ISSUE_ITEM,
        detailPayload: githubDetailPayload(),
        tasksSupported: true,
        itemAvailableLabels: [],
        itemAvailableLabelsError: '',
        itemLabelsLoading: false,
        itemLabelsError: '',
        itemAssignableUsers: [],
        itemAssignableUsersLoading: false,
        itemAssignableUsersError: '',
        itemBodyDraft: ''
      },
      actions: () => ({}),
      state: (model) => ({
        labels: model.itemAvailableLabels,
        labelsError: model.itemLabelsError,
        labelsLoading: model.itemLabelsLoading,
        users: model.itemAssignableUsers,
        usersError: model.itemAssignableUsersError,
        usersLoading: model.itemAssignableUsersLoading
      })
    })
  }
  const linearTeamContext: MountAdapter = (context) => {
    const useEffects = load<
      typeof import('../../../tasks/use-mobile-tasks-list-and-detail-effects')
    >('use-mobile-tasks-list-and-detail-effects.tsx').useMobileTasksListAndDetailEffects
    return mountModelHook(context, {
      useHook: (model) => useEffects(model),
      fixture: {
        actionItem: null,
        activeGitHubProject: null,
        activeGitHubProjectViewId: null,
        appliedGithubProjectSearch: undefined,
        appliedQuery: '',
        connState: 'connected',
        copiedLinkResetTimerRef: { current: null },
        githubKind: 'issues',
        githubMode: 'items',
        githubPreset: 'issues',
        hostedRepos: [HOSTED_REPO],
        jiraFilter: 'assigned',
        linearConnected: true,
        linearFilter: 'all',
        linearMetadataItem: null,
        loadGitHubProjectTable: async () => {},
        loadGitHubProjects: async () => {},
        loadLinearContext: async () => {},
        loadTasks: async () => {},
        persistTaskResumeState: () => {},
        provider: 'linear',
        refreshJiraConnection: async () => {},
        query: '',
        refreshTasks: () => {},
        selectGitHubProject: async () => {},
        showCreateTask: false,
        showGitHubProjectPicker: false,
        taskStateHydrated: true,
        taskUiReady: true,
        tasksSupported: true,
        linearTeams: [],
        linearStates: [],
        linearStatesLoading: false,
        createTeamId: null
      },
      actions: ({ model, update }) => ({
        'open-composer': () => {
          model.showCreateTask = true
          return update()
        },
        'select-metadata-item': () => {
          model.linearMetadataItem = LINEAR_ITEM
          return update()
        }
      }),
      state: (model) => ({
        teams: model.linearTeams,
        createTeamId: model.createTeamId,
        states: model.linearStates,
        statesLoading: model.linearStatesLoading
      })
    })
  }
  return {
    'tasks.item-detail-metadata': itemMetadata,
    'tasks.linear-team-context': linearTeamContext
  }
}
