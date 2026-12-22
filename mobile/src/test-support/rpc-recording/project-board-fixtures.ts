import { REPO_ID, githubDetailPayload } from './task-item-fixtures'

export const PROJECT_HOST = 'github.enterprise.test'

export const PROJECT_REPO = { id: REPO_ID, displayName: 'Repo', path: '/repo' }

export const ISSUE_ROW = {
  id: 'item-1',
  itemType: 'ISSUE',
  content: {
    repository: 'owner/repo',
    number: 1,
    url: 'https://github.com/owner/repo/issues/1',
    state: 'OPEN',
    labels: [],
    assignees: [],
    issueType: null
  },
  fieldValuesByFieldId: {}
} as const

export const PR_ROW = {
  id: 'item-2',
  itemType: 'PULL_REQUEST',
  content: {
    repository: 'owner/repo',
    number: 2,
    url: 'https://github.com/owner/repo/pull/2',
    state: 'OPEN',
    labels: [],
    assignees: [],
    issueType: null
  },
  fieldValuesByFieldId: {}
} as const

const STATUS_FIELD = {
  id: 'field-1',
  name: 'Status',
  dataType: 'SINGLE_SELECT',
  options: []
}

export const PROJECT_TABLE = {
  project: { id: 'project-1', title: 'Board', number: 3 },
  selectedView: { id: 'view-1', number: 1, name: 'Table', filter: '', layout: 'TABLE_LAYOUT' },
  fields: [STATUS_FIELD],
  rows: [ISSUE_ROW, PR_ROW]
}

/** The board model members every project-row hook reads; spread it and override per hook. */
export function projectBoardFixture() {
  return {
    activeGitHubProjectHost: PROJECT_HOST,
    findProjectRowRepo: () => PROJECT_REPO,
    projectMutating: false,
    projectRowDetail: githubDetailPayload(),
    projectRowItem: ISSUE_ROW,
    githubProjectTable: PROJECT_TABLE,
    projectRowDetailError: '',
    projectRowDetailRefreshSeq: 0
  }
}
