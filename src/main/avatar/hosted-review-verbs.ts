import { getRepoExecutionHostId } from '../../shared/execution-host'
import { buildMergeAction } from '../../shared/fork-hosted-review-sitter/decision-action-builders'
import type {
  HostedReviewCheckSnapshot,
  HostedReviewSitterDefinition,
  HostedReviewSnapshot
} from '../../shared/fork-hosted-review-sitter/types'
import { gitLabJobTraceToLogExcerpt } from '../../shared/gitlab-job-log-excerpt'
import {
  HOSTED_REVIEW_FAILURE_DEFAULT_LINES,
  HOSTED_REVIEW_FAILURE_MAX_LINES,
  type HostedReviewAbsent,
  type HostedReviewChecksResult,
  type HostedReviewFailedJob,
  type HostedReviewFailuresResult,
  type HostedReviewMergePin,
  type HostedReviewMergePreview,
  type HostedReviewMergeResult,
  type HostedReviewShowResult
} from '../../shared/rpc-contract/hosted-review-verb-params'
import { createHostedReviewSitterProvider } from '../fork-hosted-review-sitter/provider'
import {
  resolveHostedReviewSitterGitExecution,
  type HostedReviewSitterGitExecution
} from '../fork-hosted-review-sitter/provider-git'
import { loadGitHubState } from '../fork-hosted-review-sitter/provider-github-read'
import { loadGitLabState, runGitLabApi } from '../fork-hosted-review-sitter/provider-gitlab-read'
import { getPRCheckDetails } from '../github/client/check/get-pr-check-details'
import {
  isCheckJobFailureState,
  PR_CHECK_LOG_TAIL_JOB_LIMIT
} from '../github/client/check/check-job-log-tails'
import type { Store } from '../persistence'
import { getLocalProjectWorktreeGitOptions } from '../project-runtime-git-options'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { getHostedReviewForBranch } from '../source-control/hosted-review'

export type AdHocHostedReviewTarget =
  | HostedReviewAbsent
  | { definition: HostedReviewSitterDefinition }

const boundStores = new WeakMap<QuirkyRuntimeService, Store>()

/** Gives the review RPC methods the persistence store of the runtime they run on. */
export function bindHostedReviewVerbStore(runtime: QuirkyRuntimeService, store: Store): void {
  boundStores.set(runtime, store)
}

export function requireHostedReviewVerbStore(runtime: QuirkyRuntimeService): Store {
  const store = boundStores.get(runtime)
  if (!store) {
    throw new Error('Hosted review verbs are unavailable on this runtime')
  }
  return store
}

/**
 * Resolves a worktree's open GitHub PR or GitLab MR into a sitter definition without enrolling a
 * sitter. A folder workspace, a detached HEAD, or a branch with no open review answers with a
 * reason instead of throwing. The definition grants no capability; callers decide authority.
 */
export async function buildAdHocHostedReviewDefinition(
  runtime: QuirkyRuntimeService,
  store: Store,
  worktreeSelector: string
): Promise<AdHocHostedReviewTarget> {
  const scope = await runtime.showTerminalWorkspaceLaunchScope(worktreeSelector)
  if (scope.folderWorkspace || !scope.repo) {
    return { review: null, reason: 'folder' }
  }
  const workspace = await runtime.showManagedWorktree(`id:${scope.id}`)
  const repo = store.getRepo(workspace.repoId)
  if (!repo) {
    throw new Error('Hosted review repository is unavailable')
  }
  const worktree = workspace.git
  const branch = worktree.branch?.replace(/^refs\/heads\//, '') ?? ''
  if (!worktree.path || worktree.isBare || worktree.prunable || !branch) {
    return { review: null, reason: 'no-branch' }
  }
  const metadata = store.getWorktreeMeta(workspace.id)
  const review = await getHostedReviewForBranch({
    repoPath: worktree.path,
    executionHostId: getRepoExecutionHostId(repo),
    branch,
    linkedGitHubPR: metadata?.linkedPR ?? null,
    linkedGitLabMR: metadata?.linkedGitLabMR ?? null,
    currentHeadOid: worktree.head || null,
    active: true,
    localGitExecOptions: {
      ...getLocalProjectWorktreeGitOptions(store, repo),
      admissionTier: 'interactive'
    }
  })
  if (
    !review ||
    (review.provider !== 'github' && review.provider !== 'gitlab') ||
    (review.state !== 'open' && review.state !== 'draft')
  ) {
    return { review: null, reason: 'no-review' }
  }
  return {
    definition: {
      repoId: repo.id,
      worktreeId: workspace.id,
      repoPath: worktree.path,
      capabilities: {
        updateBranch: 'off',
        resolveConflicts: 'off',
        fixChecks: 'off',
        merge: 'off'
      },
      branch,
      provider: review.provider,
      reviewNumber: review.number,
      reviewUrl: review.url,
      branchUpdateMode: 'merge-base-update',
      mergeMethod: null,
      mergeCheckScope: 'required'
    }
  }
}

/** Reads the worktree's review straight from the provider, bypassing every cache. */
export async function readReview(
  runtime: QuirkyRuntimeService,
  store: Store,
  worktreeSelector: string
): Promise<HostedReviewShowResult> {
  const target = await buildAdHocHostedReviewDefinition(runtime, store, worktreeSelector)
  if (!('definition' in target)) {
    return target
  }
  const provider = createHostedReviewSitterProvider(runtime, store)
  return { review: await provider.read(target.definition, { fresh: true }) }
}

export async function readReviewChecks(
  runtime: QuirkyRuntimeService,
  store: Store,
  worktreeSelector: string
): Promise<HostedReviewChecksResult> {
  const read = await readReview(runtime, store, worktreeSelector)
  if (read.review === null) {
    return read
  }
  return {
    headSha: read.review.headSha,
    checks: read.review.checks,
    checksComplete: read.review.checksComplete,
    readiness: read.review.providerReadiness
  }
}

function clampFailureLines(maxLines: number | undefined): number {
  if (maxLines === undefined || !Number.isFinite(maxLines) || maxLines < 1) {
    return HOSTED_REVIEW_FAILURE_DEFAULT_LINES
  }
  return Math.min(Math.floor(maxLines), HOSTED_REVIEW_FAILURE_MAX_LINES)
}

function lastLines(text: string | null, maxLines: number): string | null {
  if (text === null) {
    return null
  }
  const lines = text.split('\n')
  return lines.length <= maxLines ? text : lines.slice(-maxLines).join('\n')
}

function failedCurrentHeadChecks(review: HostedReviewSnapshot): HostedReviewCheckSnapshot[] {
  return review.checks.filter(
    (check) => check.state === 'failed' && check.headSha === review.headSha
  )
}

function jobWithoutLog(
  check: HostedReviewCheckSnapshot,
  url: string | null,
  logState: 'error' | 'unavailable'
): HostedReviewFailedJob {
  return { name: check.name, url, logTail: null, logState }
}

async function readGitHubFailedJobs(
  definition: HostedReviewSitterDefinition,
  git: HostedReviewSitterGitExecution,
  maxLines: number
): Promise<{ headSha: string; jobs: HostedReviewFailedJob[] }> {
  const state = await loadGitHubState(definition, git, true)
  const jobs: HostedReviewFailedJob[] = []
  const seenJobIds = new Set<number>()
  for (const check of failedCurrentHeadChecks(state.snapshot)) {
    if (jobs.length >= PR_CHECK_LOG_TAIL_JOB_LIMIT) {
      break
    }
    const workflow = check.checkId.match(/^workflow:(\d+):check:(\d+|unknown)$/)
    const direct = check.checkId.match(/^check:(\d+)$/)
    if (!workflow && !direct) {
      jobs.push(jobWithoutLog(check, null, 'unavailable'))
      continue
    }
    let details: Awaited<ReturnType<typeof getPRCheckDetails>>
    try {
      details = await getPRCheckDetails(
        definition.repoPath,
        {
          ...(workflow ? { workflowRunId: Number(workflow[1]) } : {}),
          ...(direct ? { checkRunId: Number(direct[1]) } : {}),
          checkName: check.name,
          prRepo: state.ownerRepo
        },
        git.connectionId,
        git.localGitOptions
      )
    } catch {
      jobs.push(jobWithoutLog(check, null, 'error'))
      continue
    }
    const failedJobs = (details?.jobs ?? []).filter(
      (job) =>
        isCheckJobFailureState(job.conclusion ?? job.status) &&
        (job.id === null || !seenJobIds.has(job.id))
    )
    if (failedJobs.length === 0) {
      jobs.push(jobWithoutLog(check, details?.url ?? null, 'unavailable'))
      continue
    }
    for (const job of failedJobs) {
      if (job.id !== null) {
        seenJobIds.add(job.id)
      }
      const logState =
        job.logState === 'available' || job.logState === 'empty' || job.logState === 'error'
          ? job.logState
          : 'unavailable'
      jobs.push({
        name: job.name,
        url: job.url,
        logTail: lastLines(job.logTail, maxLines),
        logState
      })
    }
  }
  return { headSha: state.snapshot.headSha, jobs: jobs.slice(0, PR_CHECK_LOG_TAIL_JOB_LIMIT) }
}

async function readGitLabFailedJobs(
  definition: HostedReviewSitterDefinition,
  git: HostedReviewSitterGitExecution,
  maxLines: number
): Promise<{ headSha: string; jobs: HostedReviewFailedJob[] }> {
  const state = await loadGitLabState(definition, git, true)
  const jobs: HostedReviewFailedJob[] = []
  for (const check of failedCurrentHeadChecks(state.snapshot).slice(
    0,
    PR_CHECK_LOG_TAIL_JOB_LIMIT
  )) {
    const match = check.checkId.match(/^job:([^:]+):(\d+)$/)
    if (!match) {
      jobs.push(jobWithoutLog(check, null, 'unavailable'))
      continue
    }
    const jobPath = `projects/${match[1]}/jobs/${match[2]}`
    let url: string | null = null
    try {
      const job: unknown = JSON.parse(
        await runGitLabApi(definition, git, state.projectRef, [jobPath])
      )
      const webUrl = job && typeof job === 'object' && 'web_url' in job ? job.web_url : null
      url = typeof webUrl === 'string' ? webUrl : null
    } catch {
      url = null
    }
    try {
      const trace = await runGitLabApi(definition, git, state.projectRef, [`${jobPath}/trace`])
      const excerpt = gitLabJobTraceToLogExcerpt(trace)
      jobs.push({
        name: check.name,
        url,
        logTail: excerpt ? lastLines(excerpt, maxLines) : null,
        logState: excerpt ? 'available' : 'empty'
      })
    } catch {
      jobs.push(jobWithoutLog(check, url, 'error'))
    }
  }
  return { headSha: state.snapshot.headSha, jobs }
}

/**
 * Lists the failing jobs on the review's current head with the tail of each job log, capped at
 * `maxLines` per job (default and at most 200) and at most five jobs.
 */
export async function readFailures(
  runtime: QuirkyRuntimeService,
  store: Store,
  worktreeSelector: string,
  maxLines?: number
): Promise<HostedReviewFailuresResult> {
  const target = await buildAdHocHostedReviewDefinition(runtime, store, worktreeSelector)
  if (!('definition' in target)) {
    return target
  }
  const lines = clampFailureLines(maxLines)
  const git = await resolveHostedReviewSitterGitExecution(runtime, store, target.definition)
  switch (target.definition.provider) {
    case 'github':
      return readGitHubFailedJobs(target.definition, git, lines)
    case 'gitlab':
      return readGitLabFailedJobs(target.definition, git, lines)
  }
}

/**
 * Merges (or enqueues, when the provider requires a merge queue) the worktree's review. Without
 * `confirm: true` it only previews. The provider re-checks its merge gates at execution time, and
 * a failed gate is thrown as the provider's own error.
 */
export async function mergeReview(
  runtime: QuirkyRuntimeService,
  store: Store,
  input: {
    worktree: string
    method?: HostedReviewSitterDefinition['mergeMethod']
    confirm?: boolean
    expected?: HostedReviewMergePin
  }
): Promise<HostedReviewMergeResult> {
  const target = await buildAdHocHostedReviewDefinition(runtime, store, input.worktree)
  if (!('definition' in target)) {
    if (input.expected !== undefined) {
      throw new Error('The review you approved is no longer available.')
    }
    return target
  }
  const definition: HostedReviewSitterDefinition = {
    ...target.definition,
    mergeMethod: input.method ?? null
  }
  const provider = createHostedReviewSitterProvider(runtime, store)
  const review = await provider.read(definition, { fresh: true })
  const action = buildMergeAction(review, definition)
  if (!action || (action.kind !== 'merge' && action.kind !== 'enqueue')) {
    if (input.expected !== undefined) {
      throw new Error('The merge or queue action changed after approval.')
    }
    return { status: 'already-enqueued' }
  }
  const preview: HostedReviewMergePreview = {
    provider: review.provider,
    reviewNumber: review.reviewNumber,
    url: review.url,
    headSha: review.headSha,
    draft: review.draft,
    action: action.kind,
    mergeMethod: action.kind === 'merge' ? action.mergeMethod : definition.mergeMethod,
    readiness: review.providerReadiness,
    checksComplete: review.checksComplete
  }
  const { expected } = input
  if (
    expected !== undefined &&
    (expected.url !== preview.url ||
      expected.headSha !== preview.headSha ||
      expected.action !== preview.action ||
      expected.mergeMethod !== preview.mergeMethod)
  ) {
    throw new Error('The review, commit or merge method changed after approval.')
  }
  if (input.confirm !== true) {
    return { status: 'needs_confirmation', preview }
  }
  const result = await provider.execute(definition, action, async () => {})
  return { status: 'done', preview, result }
}
