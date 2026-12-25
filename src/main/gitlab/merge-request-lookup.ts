import type { MRInfo } from '../../shared/gitlab-types'
import { normalizePRHeadSha } from '../../shared/github/pull-request-head-sha'
import { isSafeGitRefName } from '../../shared/git-status-upstream-ref'
import { gitExecFileAsync } from '../git/runner'
import {
  excludeUnrelatedForkMergeRequests,
  type MergeRequestProjectIds
} from './branch-merge-request-source'
import { derivePipelineStatus, mapMRInfo } from './mappers'
import {
  acquire,
  getGlabKnownHosts,
  getProjectRef,
  glabHostnameArgs,
  glabRepoExecOptions,
  glabExecFileAsync,
  release,
  type ProjectRef
} from './gl-utils'
import { encodedProject } from './project-path-encoding'
import {
  hasHostedReviewLocalGitOptions,
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../source-control/hosted-review-git-options'
import { shouldHideNonOpenReviewOnDefaultBranch } from '../source-control/repo-default-branch'

type GitLabBranchLookupOptions = HostedReviewExecutionOptions & { currentHeadOid?: string | null }
type BranchMergeRequestRow = Parameters<typeof mapMRInfo>[0] & MergeRequestProjectIds
type HostedReviewLocalGitOptions = ReturnType<typeof getHostedReviewLocalGitOptions>

// Why: a small page lets newer fork MRs, or a just-closed MR, hide our own open one.
const BRANCH_MR_LOOKUP_PAGE_SIZE = 50

// Why: `source_branch` matches by name in every fork, so an open MR replaces only one from its own project.
function preferOpenMergeRequest(rows: BranchMergeRequestRow[]): BranchMergeRequestRow {
  const newest = rows[0]
  const sourceProjectId = newest.source_project_id
  if (typeof sourceProjectId !== 'number') {
    return newest
  }
  return (
    rows.find((mr) => mr.state === 'opened' && mr.source_project_id === sourceProjectId) ?? newest
  )
}

function hostedReviewLocalGitOptionArgs(
  options: HostedReviewExecutionOptions = {}
): [] | [HostedReviewLocalGitOptions] {
  return hasHostedReviewLocalGitOptions(options) ? [getHostedReviewLocalGitOptions(options)] : []
}

export async function getProjectSlug(
  repoPath: string,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<ProjectRef | null> {
  const localGitArgs = hostedReviewLocalGitOptionArgs(options)
  const knownHosts = await getGlabKnownHosts(connectionId, localGitArgs[0])
  return getProjectRef(repoPath, knownHosts, connectionId, ...localGitArgs)
}

/**
 * Fetch a single merge request with pipeline status rolled up.
 * Returns null when the MR doesn't exist or glab fails.
 */
export async function getMergeRequest(
  repoPath: string,
  iid: number,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<MRInfo | null> {
  const localGitArgs = hostedReviewLocalGitOptionArgs(options)
  const localGitOptions = localGitArgs[0] ?? {}
  const knownHosts = await getGlabKnownHosts(connectionId, localGitOptions)
  const projectRef = await getProjectRef(repoPath, knownHosts, connectionId, ...localGitArgs)
  await acquire()
  try {
    const args = projectRef
      ? [
          'api',
          ...glabHostnameArgs(projectRef, connectionId),
          `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}`
        ]
      : ['mr', 'view', String(iid), '--output', 'json']
    const { stdout } = await glabExecFileAsync(
      args,
      glabRepoExecOptions(repoPath, connectionId, localGitOptions)
    )
    const data = JSON.parse(stdout) as Parameters<typeof mapMRInfo>[0] & {
      head_pipeline?: { status?: string } | null
      pipeline?: { status?: string } | null
    }
    // glab serializes GitLab's null changes_count as ''.
    if (data.changes_count === '') {
      data.changes_count = null
    }
    // Why: older GitLab instances expose `pipeline` instead of `head_pipeline`; try both.
    const pipelineStatus = derivePipelineStatus(data.head_pipeline ?? data.pipeline ?? null)
    return { ...mapMRInfo(data, pipelineStatus), ...(projectRef ? { projectRef } : {}) }
  } catch {
    return null
  } finally {
    release()
  }
}

async function resolveBranchHead(
  repoPath: string,
  branch: string,
  connectionId: string | null | undefined,
  options: GitLabBranchLookupOptions
): Promise<string | undefined> {
  const supplied = normalizePRHeadSha(options.currentHeadOid)
  const ref = `refs/heads/${branch}`
  if (supplied || connectionId || !isSafeGitRefName(ref)) {
    return supplied
  }
  try {
    const { stdout } = await gitExecFileAsync(['rev-parse', '--verify', `${ref}^{commit}`], {
      cwd: repoPath,
      ...getHostedReviewLocalGitOptions(options)
    })
    return normalizePRHeadSha(stdout.trim())
  } catch {
    return undefined
  }
}

async function excludesBranchHead(
  fetchCommits: (page: number) => Promise<string>,
  currentHead: string
): Promise<boolean> {
  try {
    for (let page = 1; page <= 5; page += 1) {
      const commits: unknown = JSON.parse(await fetchCommits(page))
      if (!Array.isArray(commits)) {
        return false
      }
      for (const commit of commits) {
        const oid =
          commit && typeof commit === 'object' && 'id' in commit
            ? normalizePRHeadSha(commit.id)
            : undefined
        if (!oid || oid === currentHead) {
          return false
        }
      }
      if (commits.length < 100) {
        return true
      }
    }
  } catch {
    // Keep the existing association when the provider cannot prove it is stale.
  }
  return false
}

/**
 * Find the explicitly linked merge request, or the MR whose source branch matches, ignoring forks
 * the branch does not track: the most recently updated, or an open one from the same source project.
 * Returns null when neither exists.
 */
export async function getMergeRequestForBranch(
  repoPath: string,
  branch: string,
  linkedMRIid?: number | null,
  connectionId?: string | null,
  options: GitLabBranchLookupOptions = {},
  // Why: when true, a failed lookup throws instead of returning null, so callers never report a false not_found.
  throwOnFailure = false
): Promise<MRInfo | null> {
  const branchName = branch.replace(/^refs\/heads\//, '')
  if (!branchName && linkedMRIid == null) {
    return null
  }
  const localGitArgs = hostedReviewLocalGitOptionArgs(options)
  const localGitOptions = localGitArgs[0] ?? {}
  const knownHosts = await getGlabKnownHosts(connectionId, localGitOptions)
  const projectRef = await getProjectRef(repoPath, knownHosts, connectionId, ...localGitArgs)
  if (!projectRef) {
    return null
  }
  await acquire()
  try {
    const fetchByIid = async (iid: number): Promise<MRInfo> => {
      const { stdout } = await glabExecFileAsync(
        [
          'api',
          ...glabHostnameArgs(projectRef, connectionId),
          `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}?with_merge_status_recheck=true`
        ],
        glabRepoExecOptions(repoPath, connectionId, localGitOptions)
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the single-MR endpoint returns the MR fields and its optional pipeline.
      const raw = JSON.parse(stdout) as Parameters<typeof mapMRInfo>[0]
      const pipelineStatus = derivePipelineStatus(raw.head_pipeline ?? raw.pipeline ?? null)
      return { ...mapMRInfo(raw, pipelineStatus), projectRef }
    }
    if (typeof linkedMRIid === 'number') {
      return await fetchByIid(linkedMRIid)
    }
    if (branchName) {
      const { stdout } = await glabExecFileAsync(
        [
          'api',
          ...glabHostnameArgs(projectRef, connectionId),
          // Why: GitLab does not proactively recompute merge status on list endpoints, so this row
          // can sit at `unchecked` forever — and the sidebar merge button gates on MERGEABLE. Ask
          // for the async recalculation (best-effort; ignored for non-Developers when
          // `restrict_merge_status_recheck` is on) so polling converges instead of stalling.
          `projects/${encodedProject(projectRef.path)}/merge_requests?source_branch=${encodeURIComponent(branchName)}&order_by=updated_at&sort=desc&per_page=${BRANCH_MR_LOOKUP_PAGE_SIZE}&with_merge_status_recheck=true`
        ],
        glabRepoExecOptions(repoPath, connectionId, localGitOptions)
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the branch-list endpoint returns MR summaries; only their identity, state and project ids are used.
      const data = JSON.parse(stdout) as BranchMergeRequestRow[]
      const candidates = Array.isArray(data)
        ? await excludeUnrelatedForkMergeRequests(data, {
            repoPath,
            branchName,
            projectRef,
            knownHosts,
            connectionId,
            localGitOptions
          })
        : []
      if (candidates.length > 0) {
        // Why: list summaries omit head_pipeline; only the detail read can supply an authoritative check result.
        const match = preferOpenMergeRequest(candidates)
        const info = await fetchByIid(match.iid ?? match.number ?? 0)
        // Why (#9171): discard a non-open implicit branch match on the repo default branch.
        const hideOnDefaultBranch = await shouldHideNonOpenReviewOnDefaultBranch({
          state: info.state,
          reviewNumber: info.number,
          branchName,
          repoPath,
          connectionId,
          localGitOptions
        })
        if (hideOnDefaultBranch) {
          return null
        }
        const reviewHead = normalizePRHeadSha(info.headSha)
        if ((info.state === 'closed' || info.state === 'merged') && reviewHead) {
          const head = await resolveBranchHead(repoPath, branchName, connectionId, options)
          if (head && head !== reviewHead) {
            const stale = await excludesBranchHead(
              async (page) =>
                (
                  await glabExecFileAsync(
                    [
                      'api',
                      ...glabHostnameArgs(projectRef, connectionId),
                      `projects/${encodedProject(projectRef.path)}/merge_requests/${info.number}/commits?per_page=100&page=${page}`
                    ],
                    glabRepoExecOptions(repoPath, connectionId, localGitOptions)
                  )
                ).stdout,
              head
            )
            if (stale) {
              return null
            }
          }
        }
        return info
      }
    }
    return null
  } catch (error) {
    if (throwOnFailure) {
      throw error
    }
    return null
  } finally {
    release()
  }
}

/**
 * Like getMergeRequestForBranch but throws glab failures instead of returning null, so callers report 'unavailable' not a false "not found".
 */
export function getMergeRequestForBranchOrThrow(
  repoPath: string,
  branch: string,
  linkedMRIid?: number | null,
  connectionId?: string | null,
  options: GitLabBranchLookupOptions = {}
): Promise<MRInfo | null> {
  return getMergeRequestForBranch(repoPath, branch, linkedMRIid, connectionId, options, true)
}
