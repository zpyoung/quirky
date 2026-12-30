import { createElement, Fragment, useEffect, useState, type ReactNode } from 'react'
import { clearLinearMetadataCache } from '@/hooks/useIssueMetadata'
import { useAppStore, type AppState } from '@/store'
import type { TaskPageComposerActionsModel } from '@/components/use-task-page-composer-actions'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import type { LinearComment, LinearIssue } from '../../../src/shared/linear/issue-types'
import type {
  LinearCustomViewSummary,
  LinearProjectDetail
} from '../../../src/shared/linear/project-types'
import type {
  LinearTeam,
  LinearWorkflowState,
  LinearWorkspace
} from '../../../src/shared/linear/workspace-types'
import type { TaskSourceContext } from '../../../src/shared/task-source-context'
import type { Worktree } from '../../../src/shared/worktree/types'

export const workspace: LinearWorkspace = {
  id: 'linear-northstar',
  organizationId: 'northstar-org',
  organizationName: 'Northstar',
  organizationUrlKey: 'northstar',
  displayName: 'Mira Chen',
  email: null
}
export const workspaces: LinearWorkspace[] = [
  workspace,
  {
    ...workspace,
    id: 'linear-labs',
    organizationId: 'labs-org',
    organizationName: 'Labs',
    organizationUrlKey: 'labs'
  }
]
export const engineering: LinearTeam = {
  id: 'northstar-eng',
  name: 'Engineering',
  key: 'ENG',
  workspaceId: workspace.id
}
export const design: LinearTeam = {
  id: 'northstar-design',
  name: 'Design',
  key: 'DES',
  workspaceId: workspace.id
}
export const teams = [engineering, design]
export const member = { id: 'mira', displayName: 'Mira Chen' }
export const label = { id: 'accessibility', name: 'Accessibility', color: '#7c68ee' }
export const states: LinearWorkflowState[] = [
  { id: 'todo', name: 'Todo', type: 'unstarted', color: '#8b95a3', position: 0 },
  { id: 'started', name: 'In Progress', type: 'started', color: '#e3a42f', position: 1 },
  { id: 'done', name: 'Done', type: 'completed', color: '#589767', position: 2 }
]
const updatedAt = '2025-03-10T12:00:00.000Z'
export const project: LinearProjectDetail = {
  id: 'project-navigation',
  name: 'Keyboard navigation',
  workspaceId: workspace.id,
  workspaceName: workspace.organizationName,
  color: '#7c68ee',
  description: 'Make core workflows usable without a mouse.',
  content:
    '## Milestone goals\n\nMake the keyboard path discoverable and preserve focus on return.',
  lead: member,
  members: [member],
  labels: [label],
  teams: [engineering, design],
  status: states[1],
  progress: 0.6,
  startDate: '2025-03-01',
  targetDate: '2025-04-15',
  milestones: [{ id: 'focus', name: 'Focus restoration', status: 'inProgress', progress: 0.5 }],
  latestUpdate: {
    id: 'project-update',
    body: 'The first keyboard pass is complete.',
    createdAt: updatedAt,
    user: member
  }
}
export const views: LinearCustomViewSummary[] = [
  {
    id: 'view-issues',
    name: 'Accessibility triage',
    model: 'issue',
    workspaceId: workspace.id,
    workspaceName: workspace.organizationName,
    team: engineering,
    owner: member,
    shared: true,
    updatedAt
  },
  {
    id: 'view-projects',
    name: 'Design initiatives',
    model: 'project',
    workspaceId: workspace.id,
    workspaceName: workspace.organizationName,
    team: design,
    owner: member,
    shared: false,
    updatedAt
  }
]
export const issue: LinearIssue = {
  id: 'issue-focus',
  identifier: 'ENG-42',
  title: 'Restore focus after closing the issue drawer',
  workspaceId: workspace.id,
  workspaceName: workspace.organizationName,
  team: engineering,
  url: 'https://linear.app/northstar/issue/ENG-42/restore-focus',
  project,
  description:
    'Return focus to the issue row when the drawer closes.\n\n- Preserve the scroll position\n- Cover the keyboard-only flow',
  state: states[1],
  priority: 2,
  estimate: 3,
  labels: [label.name],
  labelIds: [label.id],
  assignee: member,
  updatedAt
}
export const otherIssue: LinearIssue = {
  ...issue,
  id: 'issue-shortcuts',
  identifier: 'DES-17',
  title: 'Document task shortcuts',
  url: 'https://linear.app/northstar/issue/DES-17/document-task-shortcuts',
  team: design,
  state: states[0],
  priority: 3,
  labels: [],
  labelIds: [],
  assignee: undefined
}
export const comments: LinearComment[] = [
  {
    id: 'focus-comment',
    user: member,
    createdAt: updatedAt,
    body: 'The keyboard path now restores focus to the selected issue.'
  }
]
export const attachedWorktree: Worktree = {
  id: 'storybook-repo::/storybook/focus-restoration',
  repoId: 'storybook-repo',
  path: '/storybook/focus-restoration',
  displayName: 'Focus restoration workspace',
  branch: 'refs/heads/eng-42-restore-focus',
  head: 'fixture',
  isBare: false,
  isMainWorktree: false,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: issue.identifier,
  linkedLinearIssueWorkspaceId: workspace.id,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}
export const linearSource: TaskSourceContext = {
  kind: 'task-source',
  provider: 'linear',
  projectId: 'storybook-project',
  hostId: LOCAL_EXECUTION_HOST_ID
}

export type LinearSurfaceModel = TaskPageComposerActionsModel

type StoryRuntimeCall = NonNullable<Window['api']>['runtime']['call']
type StoryStore = AppState
type Shell = Window['api']['shell']
type StoryHostOptions = {
  methods?: Record<string, () => unknown>
  openUrl?: Shell['openUrl']
  ui?: Partial<
    Pick<
      Window['api']['ui'],
      'setMarkdownEditorFocused' | 'setRichMarkdownContextMenuTarget' | 'writeClipboardText'
    >
  >
  store?: Partial<StoryStore>
}

export function LinearStoryHost({
  createOptions,
  children
}: {
  createOptions: () => StoryHostOptions
  children: ReactNode
}): ReactNode {
  const [options] = useState(createOptions)
  const [ready, setReady] = useState(false)
  // Keep the fixture effect after the surface so its passive cleanup runs last.
  return createElement(
    Fragment,
    null,
    ready ? children : null,
    createElement(LinearStoryFixture, { options, onReady: setReady })
  )
}

function LinearStoryFixture({
  options,
  onReady
}: {
  options: StoryHostOptions
  onReady: (ready: boolean) => void
}): null {
  useEffect(() => {
    const { methods, openUrl, ui, store } = options
    const previous = window.api
    const descriptor = Object.getOwnPropertyDescriptor(window, 'api')
    const previousStore: Partial<StoryStore> = {}
    if (store) {
      for (const key of Object.keys(store)) {
        Object.defineProperty(previousStore, key, {
          value: Reflect.get(useAppStore.getState(), key),
          enumerable: true
        })
      }
      useAppStore.setState(store)
    }
    const call: StoryRuntimeCall = async ({ method }) => {
      const handler = methods?.[method]
      if (!handler) {
        throw new Error(`Unconfigured Linear story method: ${method}`)
      }
      return {
        ok: true,
        id: 'storybook',
        _meta: { runtimeId: 'storybook' },
        result: await handler()
      }
    }
    if (methods) {
      clearLinearMetadataCache()
    }
    const fixture = {
      ...previous,
      ...(methods ? { runtime: { ...previous?.runtime, call } } : {}),
      ...(openUrl ? { shell: { ...previous?.shell, openUrl } } : {}),
      ...(ui ? { ui: { ...previous?.ui, ...ui } } : {})
    }
    Object.defineProperty(window, 'api', { configurable: true, value: fixture })
    onReady(true)
    return () => {
      if (store) {
        useAppStore.setState(previousStore)
      }
      if (methods) {
        clearLinearMetadataCache()
      }
      if (window.api === fixture) {
        if (descriptor) {
          Object.defineProperty(window, 'api', descriptor)
        } else {
          Reflect.deleteProperty(window, 'api')
        }
      }
    }
  }, [onReady, options])
  return null
}

export function linearMetadataMethods(): Record<string, () => unknown> {
  return {
    'linear.teamStates': () => states,
    'linear.teamLabels': () => [label],
    'linear.teamMembers': () => [member]
  }
}
