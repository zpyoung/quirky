import { describe, expect, it, vi } from 'vitest'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../shared/task-source-context'
import type { LinearIssue } from '../../../shared/linear/issue-types'
import { EMPTY_LINEAR_ISSUE_ATTRIBUTE_FILTER } from '../../../shared/linear/issue-attribute-filter'
import { selectTaskPageLinearCachedRows } from './use-task-page-linear-read-rows'

vi.mock('@/store', () => ({ useAppStore: vi.fn() }))

const source: TaskSourceContext = {
  kind: 'task-source',
  provider: 'linear',
  hostId: 'runtime:chosen',
  projectId: 'project'
}
const scope = getTaskSourceCacheScope(source)
const activeRow: LinearIssue = {
  id: 'issue',
  workspaceId: 'workspace',
  identifier: 'TASK-1',
  title: 'Current task',
  url: 'https://linear.app/example/issue/TASK-1',
  state: { name: 'Done', type: 'completed', color: '' },
  team: { id: 'team', name: 'Team', key: 'TASK' },
  labels: [],
  labelIds: [],
  priority: 0,
  updatedAt: '2026-12-10T00:00:00Z'
}
const staleRow = { ...activeRow, title: 'Unrelated cache row' }
const read = {
  taskSource: 'linear',
  linearMode: 'projects',
  linearTaskSourceContext: source,
  selectedLinearWorkspaceId: 'workspace',
  linearAttributeFilter: EMPTY_LINEAR_ISSUE_ATTRIBUTE_FILTER,
  selectedLinearProject: { id: 'project', name: 'Project', workspaceId: 'workspace' },
  linearProjectTab: 'issues',
  linearProjectIssueLimit: 36,
  selectedLinearCustomView: null,
  linearCustomViewIssueLimit: 36,
  appliedLinearSearch: '',
  linearIssueLimit: 36
} as const

function cached(issue: LinearIssue) {
  return { data: { items: [issue] }, fetchedAt: 1 }
}

describe('Linear Tasks active cache read', () => {
  it('uses only the issue collection matching the current project, host and page limit', () => {
    const other = getTaskSourceCacheScope({ ...source, hostId: 'runtime:other' })
    const store = {
      settings: null,
      getCachedLinearIssues: () => [staleRow],
      linearProjectIssueCache: {
        [`${other}::workspace::project-issues::project::36`]: cached(staleRow),
        [`${scope}::workspace::project-issues::project::20`]: cached(staleRow),
        [`${scope}::workspace::project-issues::project::36`]: cached(activeRow)
      },
      linearCustomViewIssueCache: {}
    }
    expect(selectTaskPageLinearCachedRows(store, read)).toEqual([activeRow])
    expect(
      selectTaskPageLinearCachedRows(store, { ...read, linearProjectIssueLimit: 72 })
    ).toBeUndefined()
  })
})
