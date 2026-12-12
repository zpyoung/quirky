import type { HostedReviewInfo } from '../../../shared/hosted-review'
import { ghExecFileAsync, gitExecFileAsync } from '../../git/runner'
import type { Store } from '../../persistence'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import type { ReviewIdentity, ReviewProbe, ReviewProbeResult } from './workflow-launch-ports'

const GIT_TIMEOUT_MS = 30_000
const GITHUB_PULL_URL = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function identityOf(review: HostedReviewInfo, known: ReviewIdentity | null): ReviewIdentity | null {
  if (review.provider === 'github') {
    const repo = review.githubRepository
    return {
      provider: 'github',
      repo: repo ? `${repo.owner}/${repo.repo}` : (known?.repo ?? ''),
      number: review.number
    }
  }
  if (review.provider === 'gitlab') {
    return {
      provider: 'gitlab',
      repo: review.gitlabProject?.path ?? known?.repo ?? '',
      number: review.number
    }
  }
  return null
}

function exitCodeOf(error: unknown): number | null {
  const code = typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : null
  return typeof code === 'number' ? code : null
}

/**
 * The engine's view of hosted reviews and git for a repo. A review found once is asked for again
 * by its number, so a deleted branch or a reused branch name cannot change the answer. A repo on
 * an SSH host has no local git, so only the review state can answer for it.
 */
export function createRuntimeReviewProbe(runtime: QuirkyRuntimeService, store: Store): ReviewProbe {
  const localRepoPath = (repoId: string): string | null => {
    const repo = store.getRepo(repoId)
    return repo && !repo.connectionId ? repo.path : null
  }
  const gitIn = async (repoPath: string, args: string[]): Promise<string> =>
    (await gitExecFileAsync(args, { cwd: repoPath, timeout: GIT_TIMEOUT_MS })).stdout.trim()

  return {
    async byBranch({ repoId, branch, headCommit, known }): Promise<ReviewProbeResult> {
      try {
        const review = await runtime.getHostedReviewForBranch({
          repoSelector: `id:${repoId}`,
          branch,
          currentHeadOid: headCommit,
          ...(known?.provider === 'github' ? { linkedGitHubPR: known.number } : {}),
          ...(known?.provider === 'gitlab' ? { linkedGitLabMR: known.number } : {})
        })
        if (!review || review.provider === 'unsupported') {
          return { state: 'none' }
        }
        const identity = identityOf(review, known ?? null)
        return identity
          ? { state: review.state, identity, headSha: review.headSha ?? null }
          : { state: 'none' }
      } catch (error) {
        return { state: 'unknown', reason: reasonOf(error) }
      }
    },

    async byUrl(prUrl): Promise<ReviewProbeResult> {
      const match = GITHUB_PULL_URL.exec(prUrl)
      if (!match) {
        return { state: 'unknown', reason: 'only GitHub pull request links can be checked' }
      }
      try {
        const { stdout } = await ghExecFileAsync([
          'pr',
          'view',
          prUrl,
          '--json',
          'state,isDraft,headRefOid'
        ])
        const parsed: unknown = JSON.parse(stdout)
        const state =
          typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'state') : null
        const draft =
          typeof parsed === 'object' && parsed !== null && Reflect.get(parsed, 'isDraft') === true
        const head =
          typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'headRefOid') : null
        const identity: ReviewIdentity = {
          provider: 'github',
          repo: `${match[1]}/${match[2]}`,
          number: Number(match[3])
        }
        const headSha = typeof head === 'string' ? head : null
        if (state === 'MERGED') {
          return { state: 'merged', identity, headSha }
        }
        if (state === 'CLOSED') {
          return { state: 'closed', identity, headSha }
        }
        return state === 'OPEN'
          ? { state: draft ? 'draft' : 'open', identity, headSha }
          : { state: 'unknown', reason: 'the review state was not recognized' }
      } catch (error) {
        return { state: 'unknown', reason: reasonOf(error) }
      }
    },

    async containedInBase({ repoId, commit, baseRef }) {
      const repoPath = localRepoPath(repoId)
      if (!repoPath) {
        return 'unknown'
      }
      try {
        await gitIn(repoPath, ['fetch', '--no-tags', 'origin', baseRef.replace(/^origin\//, '')])
        await gitIn(repoPath, ['merge-base', '--is-ancestor', commit, baseRef])
        return 'yes'
      } catch (error) {
        return exitCodeOf(error) === 1 ? 'no' : 'unknown'
      }
    },

    async branchHead({ repoId, branch }) {
      const repoPath = localRepoPath(repoId)
      if (!repoPath) {
        return 'unknown'
      }
      try {
        return { head: await gitIn(repoPath, ['rev-parse', '--verify', `refs/heads/${branch}`]) }
      } catch (error) {
        return exitCodeOf(error) === 128 || exitCodeOf(error) === 1 ? 'missing' : 'unknown'
      }
    }
  }
}
