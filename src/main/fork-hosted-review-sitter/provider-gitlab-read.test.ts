import { beforeEach, describe, expect, it, vi } from 'vitest'
import { explainDesiredAction } from '../../shared/fork-hosted-review-sitter/decision'
import type { HostedReviewSitterDefinition } from '../../shared/fork-hosted-review-sitter/types'
import type { HostedReviewSitterGitExecution } from './provider-git'
import { readGitLabSitterSnapshot } from './provider-gitlab-read'

const mocks = vi.hoisted(() => ({ glabExecFileAsync: vi.fn() }))

vi.mock('../gitlab/gl-utils', () => ({
  acquire: vi.fn(async () => {}),
  release: vi.fn(),
  glabExecFileAsync: mocks.glabExecFileAsync,
  glabHostnameArgs: () => [],
  glabRepoExecOptions: () => ({})
}))
vi.mock('../gitlab/client', () => ({ getProjectSlug: vi.fn() }))
vi.mock('../source-control/hosted-review', () => ({ getHostedReviewForBranch: vi.fn() }))

const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)
const PROJECT = 'projects/acme%2Fwidgets'

const definition: HostedReviewSitterDefinition = {
  repoId: 'repo-1',
  worktreeId: 'worktree-1',
  repoPath: '/repo',
  branch: 'feature',
  provider: 'gitlab',
  reviewNumber: 52,
  reviewUrl: 'https://gitlab.com/acme/widgets/-/merge_requests/52',
  capabilities: { updateBranch: 'on', resolveConflicts: 'on', fixChecks: 'on', merge: 'on' },
  branchUpdateMode: 'merge-base-update',
  mergeMethod: null,
  mergeCheckScope: 'all'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fresh read with known conflicts calls only reviewPushTarget.
const git = {
  reviewPushTarget: async () => ({ branchName: 'feature' })
} as unknown as HostedReviewSitterGitExecution

const freeProject = {
  only_allow_merge_if_pipeline_succeeds: true,
  allow_merge_on_skipped_pipeline: false,
  merge_method: 'merge',
  squash_option: 'default_off'
}

const mergeRequest = {
  state: 'opened',
  sha: HEAD,
  web_url: definition.reviewUrl,
  source_branch: 'feature',
  source_project_id: 7,
  target_branch: 'main',
  draft: false,
  has_conflicts: false,
  detailed_merge_status: 'mergeable',
  head_pipeline: { id: 9, sha: HEAD, status: 'success' }
}

const job = {
  id: 11,
  name: 'build',
  stage: 'test',
  status: 'success',
  allow_failure: false,
  pipeline: { id: 9, sha: HEAD }
}

function respondWithProject(project: Record<string, unknown> | null): void {
  mocks.glabExecFileAsync.mockImplementation(async (args: string[]) => {
    const endpoint = args[1]?.split('?')[0]
    const responses: Record<string, unknown> = {
      [PROJECT]: project,
      [`${PROJECT}/merge_requests/52`]: mergeRequest,
      [`${PROJECT}/repository/branches/main`]: { commit: { id: BASE } },
      [`${PROJECT}/pipelines/9/jobs`]: [job],
      [`${PROJECT}/pipelines/9/bridges`]: []
    }
    const response = endpoint ? responses[endpoint] : undefined
    if (!response) {
      throw new Error('glab: 404 Not Found (HTTP 404)')
    }
    return { stdout: JSON.stringify(response), stderr: '' }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('GitLab sitter project policy', () => {
  it.each([
    ['Free', freeProject],
    ['Premium', { ...freeProject, merge_trains_enabled: false }]
  ])('merges a mergeable MR when %s omits higher-tier policy fields', async (_tier, project) => {
    respondWithProject(project)

    const snapshot = await readGitLabSitterSnapshot(definition, git, { fresh: true })

    expect(snapshot.providerReadiness).toEqual({ verdict: 'ready', blockers: [] })
    expect(
      explainDesiredAction(
        snapshot,
        definition,
        { watcherId: 'sitter-1', entries: [] },
        { freshness: 'live', preparedCommit: null }
      )
    ).toMatchObject({ action: { kind: 'merge', headSha: HEAD } })
  })

  it.each([
    ['the project read fails', null],
    [
      'merge train enforcement has no enabled flag',
      { ...freeProject, merge_train_enforcement: 'enforce_for_all_users' }
    ]
  ])('keeps readiness and the queue unknown when %s', async (_case, project) => {
    respondWithProject(project)

    const snapshot = await readGitLabSitterSnapshot(definition, git, { fresh: true })

    expect(snapshot.providerReadiness.verdict).toBe('unknown')
    expect(snapshot.queue.membership).toBe('unknown')
  })
})
