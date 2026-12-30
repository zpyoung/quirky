import type { GitStatusEntry } from '../../../src/shared/git-status-types'
import type { Repo } from '../../../src/shared/repo-types'
import type { Worktree } from '../../../src/shared/worktree/types'
import type {
  PRCheckDetail,
  PRCheckJob,
  PRCheckRunDetails
} from '../../../src/shared/github/check-types'

export const reviewBranch = 'feature/session-timeouts'
export const repositoryPath = '/storybook/signal-desktop'

export const reviewRepo: Repo = {
  id: 'storybook-review',
  path: repositoryPath,
  displayName: 'Signal Desktop',
  badgeColor: 'blue',
  addedAt: 0
}

export const reviewWorktree: Worktree = {
  id: `${reviewRepo.id}::${repositoryPath}`,
  repoId: reviewRepo.id,
  path: repositoryPath,
  displayName: 'Session timeouts',
  branch: reviewBranch,
  head: '0123456789012345678901234567890123456789',
  isBare: false,
  isMainWorktree: false,
  comment: '',
  linkedIssue: null,
  linkedPR: 42,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

export function installReviewApi(overrides: {
  [Key in 'runtime' | 'ui']?: Partial<Window['api'][Key]>
}) {
  const descriptor = Object.getOwnPropertyDescriptor(window, 'api')
  const api = window.api
  const installed = {
    ...api,
    ...(overrides.runtime && { runtime: { ...api?.runtime, ...overrides.runtime } }),
    ...(overrides.ui && { ui: { ...api?.ui, ...overrides.ui } })
  }
  Object.defineProperty(window, 'api', { configurable: true, value: installed })
  return () => {
    if (window.api !== installed) {
      return
    }
    if (descriptor) {
      Object.defineProperty(window, 'api', descriptor)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
}

export function installReviewRuntime(call: Window['api']['runtime']['call']) {
  return installReviewApi({ runtime: { call, cancelCall: () => undefined } })
}

export const untrackedFile: GitStatusEntry = {
  path: 'src/timeouts.ts',
  status: 'untracked',
  area: 'untracked',
  added: 19
}

export const workingChanges: GitStatusEntry[] = [
  { path: 'docs/session-policy.md', status: 'modified', area: 'staged', added: 14, removed: 2 },
  { path: 'src/session.ts', status: 'modified', area: 'unstaged', added: 28, removed: 6 },
  untrackedFile
]

export const conflictEntry: GitStatusEntry = {
  path: 'src/defaults.ts',
  status: 'modified',
  area: 'unstaged',
  conflictKind: 'both_modified',
  conflictStatus: 'unresolved'
}

export const failedCheck: PRCheckDetail = {
  name: 'Unit tests',
  status: 'completed',
  conclusion: 'failure',
  url: null,
  checkRunId: 23
}

export const passingCheck: PRCheckDetail = {
  name: 'Typecheck',
  status: 'completed',
  conclusion: 'success',
  url: null
}

export const pendingCheck: PRCheckDetail = {
  name: 'Build desktop',
  status: 'in_progress',
  conclusion: null,
  url: null,
  checkRunId: 24
}

export const checkLog =
  'Running session tests\n::error::Expected the expired session to be rejected\nProcess completed with exit code 1.'

export const failedJob: PRCheckJob = {
  id: 73,
  name: 'Unit tests / Linux',
  status: 'completed',
  conclusion: 'failure',
  startedAt: null,
  completedAt: null,
  url: null,
  logTail: checkLog,
  logState: 'available',
  steps: [
    {
      name: 'Run session tests',
      status: 'completed',
      conclusion: 'failure',
      startedAt: null,
      completedAt: null
    }
  ]
}

export const failedCheckDetails: PRCheckRunDetails = {
  name: failedCheck.name,
  status: failedCheck.status,
  conclusion: failedCheck.conclusion,
  url: null,
  detailsUrl: null,
  startedAt: null,
  completedAt: null,
  title: 'A session expiry test failed',
  summary: null,
  text: null,
  annotations: [
    {
      path: 'src/session.test.ts',
      startLine: 48,
      endLine: 48,
      annotationLevel: 'failure',
      title: 'Session expired',
      message: 'The expired session was accepted.',
      rawDetails: null
    }
  ],
  jobs: [failedJob]
}
