import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { getLocalPreflightContext, localPreflightContextKey } from '@/lib/local-preflight-context'
import type { GitLabApi } from '@/runtime/gitlab-api-contract'
import type {
  GitLabTodo,
  GitLabWorkItem,
  GitLabWorkItemDetails,
  MRComment
} from '../../../src/shared/gitlab-types'
import { getDefaultSettings } from '../../../src/shared/constants'
import type { Repo } from '../../../src/shared/repo-types'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import type { StoryEnvironment } from '../environment'
import { createReviewDetails, mrDescription, users } from './gitlab-review-data'

const projectRef = { host: 'gitlab.example.invalid', path: 'studio/dispatch' }
const projectUrl = `https://${projectRef.host}/${projectRef.path}`
const updatedAt = '2026-12-21T12:00:00.000Z'
export const gitLabRepo: Repo = {
  id: 'storybook-gitlab-dispatch',
  path: '/preview/dispatch',
  displayName: 'Dispatch',
  badgeColor: '#e96c35',
  addedAt: Date.parse(updatedAt),
  gitRemoteIdentity: {
    canonicalKey: `${projectRef.host}/${projectRef.path}`,
    remoteName: 'origin',
    remoteUrl: `${projectUrl}.git`
  }
}

function workItem(
  type: GitLabWorkItem['type'],
  number: number,
  title: string,
  state: GitLabWorkItem['state'] = 'opened'
): GitLabWorkItem {
  const route = type === 'issue' ? 'issues' : 'merge_requests'
  return {
    id: `${type}-${number}`,
    type,
    number,
    title,
    state,
    updatedAt,
    projectRef,
    url: `${projectUrl}/-/${route}/${number}`,
    repoId: gitLabRepo.id,
    author: 'mira',
    labels: ['dispatch'],
    ...(type === 'mr' ? { branchName: 'dispatch/retry-window', baseRefName: 'main' } : {})
  }
}

export const gitLabIssue = workItem('issue', 42, 'Document retry windows')
export const secondGitLabIssue = workItem('issue', 47, 'Audit dispatch metrics')
export const gitLabMR = workItem('mr', 18, 'Bound retries for dispatch jobs')
export const mergedGitLabMR = workItem('mr', 12, 'Record retry attempts', 'merged')
export const closedGitLabMR = workItem('mr', 9, 'Remove the legacy dispatch timer', 'closed')
const otherMR = workItem('mr', 21, 'Stream dispatch metrics')
export const issueDescription = 'Explain the retry window and when a failed job stops retrying.'
export const jobLog = 'FAIL retry.test.ts: expected a capped delay'
export const listFailure = 'Could not load GitLab work items. Refresh to try again.'

function makeTodo(item: GitLabWorkItem, actionName: string): GitLabTodo {
  return {
    id: item.number,
    actionName,
    targetType: item.type === 'issue' ? 'Issue' : 'MergeRequest',
    targetIid: item.number,
    targetTitle: item.title,
    targetUrl: item.url,
    projectPath: projectRef.path,
    authorUsername: 'mira',
    authorAvatarUrl: '',
    updatedAt,
    state: 'pending'
  }
}

export type GitLabScenario =
  | 'normal'
  | 'empty'
  | 'failure'
  | 'loading'
  | 'no-project'
  | 'detail-failure'
  | 'detail-loading'
  | 'no-pipeline'
  | 'log-failure'
  | 'log-loading'
  | 'no-files'
  | 'no-comments'

type RuntimeCall = Window['api']['runtime']['call']
type ShellOpen = Window['api']['shell']['openUrl']
type RuntimeStatus = Window['api']['runtime']['getStatus']
type ApiResult<Key extends keyof GitLabApi> = Awaited<ReturnType<GitLabApi[Key]>>

function createGitLabRuntime(scenario: GitLabScenario, environment: StoryEnvironment) {
  let nextCommentId = 2
  const empty = scenario === 'empty' || environment.data === 'empty'
  const expanded = environment.data === 'overloaded'
  const listFailures = new Set<string>()
  let detailFailed = false
  const offline = environment.connection === 'offline' || environment.connection === 'reconnecting'
  const issues = [gitLabIssue, secondGitLabIssue]
  const requests = [gitLabMR, otherMR, mergedGitLabMR, closedGitLabMR]
  const details = new Map<number, GitLabWorkItemDetails>([
    ...issues.map((item): [number, GitLabWorkItemDetails] => [
      item.number,
      { item, body: issueDescription, comments: [] }
    ]),
    ...createReviewDetails(requests, projectUrl, {
      includeFiles: scenario !== 'no-files',
      includeComments: scenario !== 'no-comments',
      includePipeline: scenario !== 'no-pipeline'
    })
  ])
  if (expanded) {
    for (let i = 50; i < 75; i++) {
      const item = workItem('mr', i, `Dispatch follow-up ${i}`)
      requests.push(item)
      details.set(i, { item, body: mrDescription, comments: [] })
    }
  }
  if (environment.content !== 'normal') {
    const item = details.get(gitLabMR.number)
    if (item) {
      item.body +=
        '\n\nKeep the retry budget visible in dispatch/reports/weekly/reliability/metrics — 運用レビュー.'
    }
  }

  function addComment(
    detail: GitLabWorkItemDetails,
    body: string,
    position?: Pick<MRComment, 'path' | 'line'>
  ): ApiResult<'addMRComment'> {
    const id = nextCommentId++
    const comment: MRComment = {
      id,
      author: 'mira',
      authorAvatarUrl: '',
      body,
      createdAt: updatedAt,
      url: `${detail.item.url}#note_${id}`,
      ...position,
      ...(position ? { threadId: `discussion-${id}`, isResolved: false } : {})
    }
    detail.comments = [...detail.comments, comment]
    return { ok: true, comment }
  }

  const call: RuntimeCall = ({ method, params }) => {
    const ok = (result: unknown): Promise<RuntimeRpcResponse<unknown>> =>
      Promise.resolve({
        id: 'storybook-gitlab',
        ok: true,
        result,
        _meta: { runtimeId: 'storybook' }
      })
    const fail = (message: string) =>
      Promise.resolve<RuntimeRpcResponse<unknown>>({
        id: 'storybook-gitlab',
        ok: false,
        error: { code: 'unavailable', message }
      })
    const args = params && typeof params === 'object' ? params : {}
    const iid = 'iid' in args ? args.iid : 'number' in args ? args.number : null
    const detail = typeof iid === 'number' ? details.get(iid) : undefined
    if (
      method === 'gitlab.listIssues' ||
      method === 'gitlab.listMRs' ||
      method === 'gitlab.todos'
    ) {
      if (scenario === 'loading') {
        return new Promise<RuntimeRpcResponse<unknown>>(() => undefined)
      }
      if (
        offline ||
        environment.data === 'error' ||
        (scenario === 'failure' && !listFailures.has(method))
      ) {
        listFailures.add(method)
        return fail(listFailure)
      }
    }
    switch (method) {
      case 'gitlab.todos':
        return ok(
          empty ? [] : [makeTodo(gitLabMR, 'review_requested'), makeTodo(gitLabIssue, 'assigned')]
        )
      case 'gitlab.listIssues':
        return ok({
          items: empty
            ? []
            : 'assignee' in args && args.assignee === '@me'
              ? issues.slice(0, 1)
              : issues
        } satisfies ApiResult<'listIssues'>)
      case 'gitlab.listMRs': {
        const state = 'state' in args ? args.state : 'opened'
        const involvement = 'involvement' in args ? args.involvement : null
        const items = empty
          ? []
          : requests
              .map((original) => ({ ...original, ...details.get(original.number)?.item }))
              .filter(
                (item) =>
                  (state === 'all' || item.state === state) &&
                  (involvement !== 'reviewing' || item.number === gitLabMR.number) &&
                  (involvement !== 'authored' || item.number !== gitLabMR.number)
              )
        return ok({
          items,
          page: 1,
          perPage: 50,
          totalCount: items.length,
          totalPages: items.length ? 1 : 0
        } satisfies ApiResult<'listMRs'>)
      }
      case 'gitlab.workItemDetails':
        if (scenario === 'detail-loading') {
          return new Promise<RuntimeRpcResponse<unknown>>(() => undefined)
        }
        if (scenario === 'detail-failure' && !detailFailed) {
          detailFailed = true
          return ok(null)
        }
        return ok(detail ? { ...detail } : null)
      case 'gitlab.listLabels':
        return ok(['dispatch', 'reliability', 'documentation'])
      case 'gitlab.listAssignableUsers':
        return ok(users)
      case 'gitlab.addIssueComment':
      case 'gitlab.addMRComment':
        if (detail && 'body' in args && typeof args.body === 'string') {
          return ok(addComment(detail, args.body))
        }
        break
      case 'gitlab.addMRInlineComment': {
        const input = 'input' in args ? args.input : null
        if (
          detail &&
          input &&
          typeof input === 'object' &&
          'body' in input &&
          typeof input.body === 'string' &&
          'path' in input &&
          typeof input.path === 'string' &&
          'line' in input &&
          typeof input.line === 'number'
        ) {
          return ok(addComment(detail, input.body, { path: input.path, line: input.line }))
        }
        break
      }
      case 'gitlab.resolveMRDiscussion': {
        const discussionId = 'discussionId' in args ? args.discussionId : null
        const isResolved = 'resolved' in args && args.resolved === true
        if (detail) {
          detail.comments = detail.comments.map((comment) =>
            comment.threadId === discussionId ? { ...comment, isResolved } : comment
          )
          return ok({ ok: true } satisfies ApiResult<'resolveMRDiscussion'>)
        }
        break
      }
      case 'gitlab.updateMRReviewers': {
        const ids = 'reviewerIds' in args ? args.reviewerIds : null
        if (detail && Array.isArray(ids)) {
          detail.reviewers = users.filter(({ id }) => ids.includes(id))
          return ok({
            ok: true,
            reviewers: detail.reviewers
          } satisfies ApiResult<'updateMRReviewers'>)
        }
        break
      }
      case 'gitlab.updateMR': {
        const updates = 'updates' in args ? args.updates : null
        if (detail && updates && typeof updates === 'object') {
          const add =
            'addLabels' in updates && Array.isArray(updates.addLabels)
              ? updates.addLabels.filter((label): label is string => typeof label === 'string')
              : []
          const remove = 'removeLabels' in updates ? updates.removeLabels : null
          detail.item = {
            ...detail.item,
            title:
              'title' in updates && typeof updates.title === 'string'
                ? updates.title
                : detail.item.title,
            labels: [
              ...detail.item.labels.filter(
                (label) => !Array.isArray(remove) || !remove.includes(label)
              ),
              ...add
            ]
          }
          if ('body' in updates && typeof updates.body === 'string') {
            detail.body = updates.body
          }
          return ok({ ok: true } satisfies ApiResult<'updateMR'>)
        }
        break
      }
      case 'gitlab.updateMRState':
      case 'gitlab.mergeMR':
        if (detail) {
          const state =
            method === 'gitlab.mergeMR'
              ? 'merged'
              : 'state' in args && args.state === 'closed'
                ? 'closed'
                : 'opened'
          detail.item = { ...detail.item, state }
          return ok({ ok: true } satisfies ApiResult<'mergeMR'>)
        }
        break
      case 'gitlab.jobTrace':
        if (scenario === 'log-loading') {
          return new Promise<RuntimeRpcResponse<unknown>>(() => undefined)
        }
        return ok(
          (scenario === 'log-failure'
            ? { ok: false, error: 'You do not have permission to view this job log.' }
            : {
                ok: true,
                trace:
                  'jobId' in args && args.jobId === 301 ? jobLog : 'Bundle completed successfully.'
              }) satisfies ApiResult<'jobTrace'>
        )
      case 'gitlab.retryJob': {
        const mr = details.get(gitLabMR.number)
        const jobId = 'jobId' in args ? args.jobId : null
        const previous = mr?.pipelineJobs?.find((job) => job.id === jobId)
        if (mr && previous) {
          const job = { ...previous, status: 'pending', duration: null, finishedAt: undefined }
          mr.pipelineJobs = mr.pipelineJobs?.map((entry) => (entry.id === job.id ? job : entry))
          if (mr.pipeline) {
            mr.pipeline = { ...mr.pipeline, status: 'pending' }
          }
          return ok({ ok: true, job } satisfies ApiResult<'retryJob'>)
        }
        break
      }
    }
    return fail(`Runtime method unavailable in Storybook: ${method}`)
  }
  return call
}

function installFixtureProperty(target: object, key: string, value: unknown): () => void {
  const before = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { configurable: true, writable: true, value })
  return () => {
    if (before) {
      Object.defineProperty(target, key, before)
    } else {
      Reflect.deleteProperty(target, key)
    }
  }
}

export function useGitLabStorySession(
  scenario: GitLabScenario,
  environment: StoryEnvironment,
  taskPage = false
): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const call = createGitLabRuntime(scenario, environment)
    const openUrl: ShellOpen = () => Promise.resolve()
    const getStatus: RuntimeStatus = () =>
      Promise.resolve({
        runtimeId: 'storybook',
        rendererGraphEpoch: 0,
        graphStatus: 'unavailable',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0,
        capabilities: []
      })
    const cleanups: (() => void)[] = []
    if (!window.api) {
      cleanups.push(installFixtureProperty(window, 'api', {}))
    }
    if (!window.api.runtime) {
      cleanups.push(installFixtureProperty(window.api, 'runtime', {}))
    }
    if (!window.api.shell) {
      cleanups.push(installFixtureProperty(window.api, 'shell', {}))
    }
    cleanups.push(installFixtureProperty(window.api.runtime, 'call', call))
    cleanups.push(installFixtureProperty(window.api.runtime, 'getStatus', getStatus))
    cleanups.push(installFixtureProperty(window.api.shell, 'openUrl', openUrl))
    if (taskPage) {
      // TaskPage reads the GitHub viewer at mount even when GitLab is selected.
      const viewer: Window['api']['gh']['viewer'] = async () => null
      if (window.api.gh) {
        cleanups.push(installFixtureProperty(window.api.gh, 'viewer', viewer))
      } else {
        cleanups.push(installFixtureProperty(window.api, 'gh', { viewer }))
      }
    }
    const state = useAppStore.getState()
    const { recordFeatureInteraction } = state
    const localOnly = () => Promise.resolve()
    useAppStore.setState({ recordFeatureInteraction: localOnly })
    cleanups.push(() => useAppStore.setState({ recordFeatureInteraction }))
    if (taskPage) {
      const {
        settings,
        repos,
        taskPageData,
        taskResumeState,
        setTaskResumeState,
        preflightStatus,
        preflightStatusContextKey,
        preflightStatusChecked,
        refreshPreflightStatus,
        checkLinearConnection,
        checkJiraConnection,
        updateSettings,
        openTaskPage,
        closeTaskPage,
        openModal
      } = state
      const fixtureSettings: NonNullable<typeof settings> = {
        ...getDefaultSettings('/preview'),
        defaultTaskSource: 'gitlab',
        visibleTaskProviders: ['gitlab']
      }
      useAppStore.setState({
        settings: fixtureSettings,
        repos: scenario === 'no-project' ? [] : [gitLabRepo],
        taskPageData: { taskSource: 'gitlab', preselectedRepoId: gitLabRepo.id },
        taskResumeState: undefined,
        setTaskResumeState: () => undefined,
        openTaskPage: (data) => {
          useAppStore.setState({ taskPageData: { ...data, taskSource: 'gitlab' } })
        },
        closeTaskPage: () => {
          useAppStore.setState({ taskPageData: { taskSource: 'gitlab' } })
        },
        preflightStatus: {
          git: { installed: true },
          gh: { installed: false, authenticated: false },
          glab: { installed: true, authenticated: true }
        },
        preflightStatusContextKey: localPreflightContextKey(
          getLocalPreflightContext({ ...state, settings: fixtureSettings })
        ),
        preflightStatusChecked: true,
        refreshPreflightStatus: localOnly,
        checkLinearConnection: localOnly,
        checkJiraConnection: localOnly,
        updateSettings: localOnly,
        openModal: () => undefined
      })
      cleanups.push(() =>
        useAppStore.setState({
          settings,
          repos,
          taskPageData,
          taskResumeState,
          setTaskResumeState,
          preflightStatus,
          preflightStatusContextKey,
          preflightStatusChecked,
          refreshPreflightStatus,
          checkLinearConnection,
          checkJiraConnection,
          updateSettings,
          openTaskPage,
          closeTaskPage,
          openModal
        })
      )
    }
    setReady(true)
    return () => {
      for (const cleanup of cleanups.toReversed()) {
        cleanup()
      }
    }
  }, [environment, scenario, taskPage])
  return ready
}
