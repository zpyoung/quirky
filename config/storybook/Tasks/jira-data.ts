import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { z } from 'zod'
import { defaultJiraListColumnIds, visibleJiraListColumns } from '@/components/jira-list-columns'
import { getJiraProjectSelectionKey } from '@/components/task-page-jira-project-selection'
import { buildJiraCreateSubmission } from '@/components/task-page-jira-create-fields'
import type { TaskPageJiraIssueDialog } from '@/components/task-page/jira/IssueDialog'
import type { TaskPageComposerActionsModel } from '@/components/use-task-page-composer-actions'
import { jiraCreateIssue, jiraGetIssueForTarget } from '@/runtime/runtime-jira-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import type { TaskSourceContext } from '../../../src/shared/task-source-context'
import type { RuntimeClientTarget } from '../../../src/shared/runtime-client-target'
import type {
  JiraComment,
  JiraConnectionStatus,
  JiraCreateField,
  JiraIssue,
  JiraProjectStatusOrder,
  JiraStatus,
  JiraTransition,
  JiraUser
} from '../../../src/shared/jira-types'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import type { StoryEnvironment } from '../environment'

const siteId = 'storybook-atlas'
const harborId = 'storybook-harbor'
const siteUrl = 'https://atlas.example.invalid'
const harborUrl = 'https://harbor.example.invalid'
const at = '2026-12-20T10:00:00.000Z'
const viewer = { accountId: 'mira', displayName: 'Mira Chen', email: 'mira@example.invalid' }
export const jiraLocalTarget = { kind: 'local' } satisfies RuntimeClientTarget
export const jiraSource: TaskSourceContext = {
  kind: 'task-source',
  provider: 'jira',
  projectId: 'storybook-jira',
  hostId: LOCAL_EXECUTION_HOST_ID
}
export const jiraStatus = {
  connected: true,
  viewer,
  sites: [
    { ...viewer, id: siteId, siteUrl, displayName: 'Atlas' },
    { ...viewer, id: harborId, siteUrl: harborUrl, displayName: 'Harbor' }
  ],
  activeSiteId: siteId,
  selectedSiteId: 'all',
  supportsScopedTokens: true
} satisfies JiraConnectionStatus
export const jiraProjects = [
  { id: '100', key: 'ATLAS', name: 'Atlas Desktop', siteId, siteName: 'Atlas' },
  { id: '200', key: 'HBR', name: 'Harbor Mobile', siteId: harborId, siteName: 'Harbor' }
] satisfies JiraIssue['project'][]
export const jiraIssueType = { id: 'bug', name: 'Bug' }
export const jiraPriority = { id: 'high', name: 'High' }
export const jiraColumns = visibleJiraListColumns(defaultJiraListColumnIds())
export const jiraStatuses: JiraStatus[] = [
  { id: 'todo', name: 'To Do', categoryKey: 'new', categoryName: 'To Do' },
  { id: 'working', name: 'In Progress', categoryKey: 'indeterminate', categoryName: 'In Progress' },
  { id: 'done', name: 'Done', categoryKey: 'done', categoryName: 'Done' }
]
export const jiraStatusOrder: JiraProjectStatusOrder = {
  statusIdsByColumn: jiraStatuses.map(({ id }) => [id]),
  columns: jiraStatuses.map(({ id, name }) => ({ name, statusIds: [id] }))
}
export const jiraIssueTitle = 'Restore keyboard focus after refresh'
export const jiraIssueDescription =
  'Refreshing the issue list returns focus to the page header. Keep focus on the selected row.'
export const jiraCommentText = 'Reproduced in the desktop list with keyboard navigation.'
export const jiraCommentFailure = 'The Jira comments request timed out.'
export const jiraTransitionFailure = 'Jira could not load available status changes.'
export const jiraConnectFailure = 'Jira rejected this preview token. Check the token and try again.'
export const jiraRequiredTransition: JiraTransition = {
  id: 'close',
  name: 'Resolve issue',
  to: jiraStatuses[2],
  fields: [
    {
      key: 'comment',
      name: 'Comment',
      required: true,
      schema: { type: 'string', system: 'comment' }
    }
  ]
}

export function makeJiraIssue(
  number = 41,
  title = jiraIssueTitle,
  status = jiraStatuses[0],
  project = jiraProjects[0]
): JiraIssue {
  const key = `${project.key}-${number}`
  return {
    id: `${number}`,
    key,
    siteId: project.siteId,
    siteName: project.siteName,
    title,
    description: jiraIssueDescription,
    url: `${project.siteId === harborId ? harborUrl : siteUrl}/browse/${key}`,
    project,
    issueType: jiraIssueType,
    status,
    labels: ['accessibility', 'desktop'],
    assignee: viewer,
    reporter: viewer,
    priority: jiraPriority,
    updatedAt: at,
    createdAt: at
  }
}

export function jiraSampleIssues(environment: StoryEnvironment): JiraIssue[] {
  if (environment.data === 'empty') {
    return []
  }
  const issues = [
    makeJiraIssue(),
    { ...makeJiraIssue(42, 'Show importer progress', jiraStatuses[1]), sprint: 'Sprint 24' },
    {
      ...makeJiraIssue(43, 'Sort archived workspaces', jiraStatuses[0], jiraProjects[1]),
      assignee: undefined
    }
  ]
  if (environment.content === 'longNames') {
    issues[0].title += ' when rebuilding a filtered issue view from a previously selected workspace'
  } else if (environment.content === 'unicode') {
    issues[1].title = 'Show importer progress · 進捗を表示'
  }
  if (environment.data === 'overloaded') {
    for (let i = 0; i < 18; i++) {
      issues.push(makeJiraIssue(50 + i, `Review migration batch ${i + 1}`, jiraStatuses[i % 3]))
    }
  }
  return issues
}

type SessionOptions = {
  connect?: 'ready' | 'busy' | 'rejected'
  comments?: 'empty' | 'retry'
  transition?: 'required' | 'retry' | 'unavailable'
}
const paramsSchema = z.object({
  key: z.string().optional(),
  body: z.string().optional(),
  siteId: z.string().optional(),
  query: z.string().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  projectId: z.string().optional(),
  issueTypeId: z.string().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  updates: z
    .object({
      title: z.string().optional(),
      labels: z.array(z.string()).optional(),
      assigneeAccountId: z.string().nullable().optional(),
      priorityId: z.string().nullable().optional(),
      transitionId: z.string().optional(),
      transitionComment: z.string().optional()
    })
    .optional()
})

type JiraStorySession = {
  call: Window['api']['runtime']['call']
  issues: () => JiraIssue[]
}

export function createJiraSession(
  initial: JiraIssue[],
  options: SessionOptions = {}
): JiraStorySession {
  const issues = new Map(initial.map((issue) => [issue.key, issue]))
  const comments = new Map<string, JiraComment[]>()
  if (options.comments !== 'empty') {
    comments.set('ATLAS-41', [
      { id: 'comment-1', body: jiraCommentText, createdAt: at, user: viewer }
    ])
  }
  let nextIssue = 70
  const transitions = [
    { id: 'start', name: 'Start progress', to: jiraStatuses[1] },
    options.transition === 'required'
      ? jiraRequiredTransition
      : { id: 'close', name: 'Resolve issue', to: jiraStatuses[2] }
  ]
  let connectRejected = options.connect === 'rejected'
  let commentsFailed = options.comments === 'retry'
  let transitionsFailed = options.transition === 'retry'
  const addComment = (key: string, body: string): string => {
    const thread = comments.get(key) ?? []
    const id = `comment-${thread.length + 1}`
    thread.push({ id, body, createdAt: at, user: viewer })
    comments.set(key, thread)
    return id
  }
  const call: Window['api']['runtime']['call'] = async ({ method, params, callId }) => {
    const id = callId ?? 'jira-story'
    const ok = (result: unknown): RuntimeRpcResponse<unknown> => ({
      id,
      ok: true,
      result,
      _meta: { runtimeId: 'storybook' }
    })
    const fail = (message: string): RuntimeRpcResponse<unknown> => ({
      id,
      ok: false,
      error: { code: 'unavailable', message }
    })
    const parsed = paramsSchema.safeParse(params ?? {})
    if (!parsed.success) {
      return fail('Invalid Jira preview request.')
    }
    const { key, updates, body } = parsed.data
    const issue = key ? issues.get(key) : undefined
    switch (method) {
      case 'jira.connect':
        if (options.connect === 'busy') {
          return new Promise(() => {})
        }
        if (connectRejected) {
          connectRejected = false
          return ok({ ok: false, error: jiraConnectFailure })
        }
        return ok({ ok: true, viewer })
      case 'jira.status':
        return ok(jiraStatus)
      case 'jira.getIssue':
        return ok(issue ?? null)
      case 'jira.createIssue': {
        const {
          projectId,
          siteId: requestedSite,
          issueTypeId,
          title,
          description,
          customFields
        } = parsed.data
        const project = jiraProjects.find(
          ({ id, siteId }) => id === projectId && siteId === requestedSite
        )
        const issueType = issueTypes.find(({ id }) => id === issueTypeId)
        if (!project || !issueType || !title) {
          return ok({
            ok: false,
            error: 'Choose a fixture project and issue type and enter a title.'
          })
        }
        const created = {
          ...makeJiraIssue(nextIssue++, title, jiraStatuses[0], project),
          assignee: customFields?.assignee === viewer.accountId ? viewer : undefined,
          description,
          issueType
        }
        issues.set(created.key, created)
        return ok({ ok: true, id: created.id, key: created.key, url: created.url })
      }
      case 'jira.listPriorities':
        return ok([jiraPriority])
      case 'jira.searchUsers':
      case 'jira.listAssignableUsers':
      case 'jira.listAssignableUsersForProject':
        return ok(
          viewer.displayName.toLowerCase().includes(parsed.data.query?.toLowerCase() ?? '')
            ? [viewer]
            : []
        )
      case 'jira.listTransitions':
        if (transitionsFailed) {
          transitionsFailed = false
          return fail(jiraTransitionFailure)
        }
        return ok(
          options.transition === 'unavailable'
            ? []
            : transitions.filter(({ to }) => to.id !== issue?.status.id)
        )
      case 'jira.issueComments':
        if (commentsFailed) {
          commentsFailed = false
          return fail(jiraCommentFailure)
        }
        return ok([...(key ? (comments.get(key) ?? []) : [])])
      case 'jira.addIssueComment':
        return ok(
          issue && body
            ? { ok: true, id: addComment(issue.key, body) }
            : { ok: false, error: 'Enter a comment on an existing issue.' }
        )
      case 'jira.updateIssue': {
        if (!issue || !updates) {
          return ok({ ok: false, error: 'The preview issue does not exist.' })
        }
        const transition = transitions.find(
          ({ id: transitionId }) => transitionId === updates.transitionId
        )
        issues.set(issue.key, {
          ...issue,
          title: updates.title ?? issue.title,
          labels: updates.labels ?? issue.labels,
          status: transition?.to ?? issue.status,
          assignee:
            updates.assigneeAccountId === undefined
              ? issue.assignee
              : updates.assigneeAccountId
                ? viewer
                : undefined,
          priority:
            updates.priorityId === undefined
              ? issue.priority
              : updates.priorityId
                ? jiraPriority
                : undefined
        })
        if (updates.transitionComment) {
          addComment(issue.key, updates.transitionComment)
        }
        return ok({ ok: true })
      }
      default:
        return fail(`“${method}” is not available in this Jira preview.`)
    }
  }
  return { call, issues: () => [...issues.values()] }
}

export function useJiraStoryBridge(
  session: JiraStorySession,
  onLink?: (value: string) => void
): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const previous = Object.getOwnPropertyDescriptor(window, 'api')
    const api = window.api
    const runtime: Pick<Window['api']['runtime'], 'call' | 'cancelCall'> = {
      call: session.call,
      cancelCall: () => {}
    }
    const shell: Pick<Window['api']['shell'], 'openUrl'> = {
      openUrl: async (url) => onLink?.(url)
    }
    const ui: Pick<Window['api']['ui'], 'writeClipboardText'> = {
      writeClipboardText: async (text) => onLink?.(text)
    }
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ...api,
        runtime: { ...api?.runtime, ...runtime },
        shell: { ...api?.shell, ...shell },
        ui: { ...api?.ui, ...ui }
      }
    })
    setReady(true)
    return () => {
      if (previous) {
        Object.defineProperty(window, 'api', previous)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
  }, [session, onLink])
  return ready
}

const issueTypes = [jiraIssueType, { id: 'task', name: 'Task' }]
const componentField: JiraCreateField = {
  key: 'customfield_10100',
  name: 'Impact',
  required: true,
  schema: { type: 'string' }
}

type JiraCreationFixture = Parameters<typeof TaskPageJiraIssueDialog>[0]['model'] &
  Pick<TaskPageComposerActionsModel, 'setNewJiraIssueTitle' | 'setNewJiraIssueProjectId'>

export function useJiraCreationFixture({
  state,
  onCreate
}: {
  state: 'closed' | 'new' | 'required' | 'loading' | 'failure' | 'submitting'
  onCreate: (issue: JiraIssue) => void
}): JiraCreationFixture {
  const [open, setOpen] = useState(state !== 'closed')
  const [title, setTitle] = useState(
    state === 'required' || state === 'submitting' ? 'Improve sync feedback' : ''
  )
  const [body, setBody] = useState('')
  const [projectId, setProjectId] = useState<string | null>(
    getJiraProjectSelectionKey(jiraProjects[0])
  )
  const [projectOpen, setProjectOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [command, setCommand] = useState('')
  const [typeId, setTypeId] = useState<string | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [assignee, setAssignee] = useState<JiraUser | null>(null)
  const [saving, setSaving] = useState(false)
  const [submissionError, setSubmissionError] = useState<string | null>(null)
  const search = useRef<HTMLInputElement | null>(null)
  const project =
    jiraProjects.find((item) => getJiraProjectSelectionKey(item) === projectId) ?? jiraProjects[0]
  const issueType = issueTypes.find(({ id }) => id === typeId) ?? issueTypes[0]
  const submitting = state === 'submitting' || saving
  const loading = state === 'loading'
  const customFields = state === 'required' ? [componentField] : []
  const missing = customFields.some(({ key }) => !fields[key]?.trim())
  return {
    submitShortcutLabel: 'Ctrl / ⌘ + Enter',
    newJiraIssueOpen: open,
    setNewJiraIssueOpen: setOpen,
    newJiraIssueTitle: title,
    setNewJiraIssueTitle: setTitle,
    newJiraIssueBody: body,
    setNewJiraIssueBody: setBody,
    setNewJiraIssueProjectId: setProjectId,
    newJiraIssueProjectComboboxOpen: projectOpen,
    newJiraIssueProjectQuery: query,
    setNewJiraIssueProjectQuery: setQuery,
    newJiraIssueProjectCommandValue: command,
    setNewJiraIssueProjectCommandValue: setCommand,
    newJiraIssueTypeId: typeId,
    setNewJiraIssueTypeId: setTypeId,
    newJiraIssueSubmitting: submitting,
    newJiraIssueProjectSearchInputRef: search,
    availableJiraIssueTypes: issueTypes,
    jiraIssueTypesLoading: false,
    jiraCreateFieldsLoading: loading,
    jiraCreateFieldsError:
      state === 'failure' ? 'Jira denied access to the create fields for ATLAS.' : submissionError,
    newJiraIssueCustomFieldValues: fields,
    setNewJiraIssueCustomFieldValues: setFields,
    includeJiraSiteNameInProjectLabel: true,
    sortedAvailableJiraProjects: jiraProjects,
    filteredNewJiraIssueProjects: jiraProjects.filter(({ key, name }) =>
      `${key} ${name}`.toLowerCase().includes(query.trim().toLowerCase())
    ),
    newJiraIssueTargetProject: project,
    newJiraIssueTargetProjectSelectionKey: getJiraProjectSelectionKey(project),
    newJiraIssueTargetType: issueType,
    visibleJiraCreateFields: customFields,
    hasMissingJiraCreateField: missing,
    handleNewJiraIssueProjectComboboxOpenChange: (value: boolean) => {
      setProjectOpen(value)
      if (value) {
        requestAnimationFrame(() => search.current?.focus())
      }
    },
    handleNewJiraIssueProjectSelect: (value: string) => {
      setProjectId(value)
      setProjectOpen(false)
      setQuery('')
      setCommand('')
      setFields({})
    },
    handleNewJiraIssueProjectTriggerKeyDown: (event: KeyboardEvent) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setProjectOpen(true)
        requestAnimationFrame(() => search.current?.focus())
      }
    },
    handleCreateNewJiraIssue: async () => {
      if (!title.trim() || loading || submitting || missing) {
        return
      }
      setSaving(true)
      setSubmissionError(null)
      try {
        const result = await jiraCreateIssue(jiraLocalTarget, {
          siteId: project.siteId,
          projectId: project.id,
          issueTypeId: issueType.id,
          title: title.trim(),
          description: body.trim(),
          ...buildJiraCreateSubmission(customFields, fields, assignee?.accountId)
        })
        if (!result.ok) {
          setSubmissionError(result.error)
          return
        }
        const issue = await jiraGetIssueForTarget(jiraLocalTarget, result.key, project.siteId)
        if (issue) {
          onCreate(issue)
        }
        setOpen(false)
        setTitle('')
        setBody('')
        setFields({})
        setAssignee(null)
      } catch (error) {
        setSubmissionError(error instanceof Error ? error.message : 'Failed to create Jira issue.')
      } finally {
        setSaving(false)
      }
    },
    handleNewJiraIssueTitleChange: setTitle,
    newJiraIssueSummaryGenerating: false,
    newJiraIssueSummaryAvailable: false,
    newJiraIssueSummaryError: null,
    jiraIssueCreationSource: jiraSource,
    jiraStatus,
    jiraStatusCurrent: true,
    jiraCreateFields: [{ key: 'assignee', name: 'Assignee', required: false }],
    newJiraIssueAssignee: assignee,
    setNewJiraIssueAssignee: setAssignee,
    providerRuntimeContextKey: 'storybook-jira'
  }
}
