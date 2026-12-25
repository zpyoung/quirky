import type { Context, RepositoryResult } from '@quirky/plugin-sdk'
import type { ReviewIdentity, ReviewProbe, ReviewProbeResult } from './workflow-launch-ports'

const unknown = (): ReviewProbeResult => ({
  state: 'unknown',
  reason: 'The host could not verify the review.'
})
function reviewLink(url: string): ReviewIdentity | null {
  const match =
    /^https:\/\/(github\.com|gitlab\.com)\/([\w.-]+(?:\/[\w.-]+)+?)\/(pull|-\/merge_requests)\/(\d+)\/?$/.exec(
      url
    )
  if (!match || !Number.isSafeInteger(Number(match[4])) || Number(match[4]) < 1) {
    return null
  }
  const github = match[1] === 'github.com'
  if (github !== (match[3] === 'pull')) {
    return null
  }
  return { provider: github ? 'github' : 'gitlab', repo: match[2], number: Number(match[4]) }
}

export function workflowRepository(
  reviews: Context['repositoryReviews'],
  projectKey: string,
  repos: string[],
  check: () => Promise<void>
): ReviewProbe {
  const inspect: Context['repositoryReviews']['inspect'] = async (query) => {
    if (!repos.includes(query.repoId)) {
      return { state: 'unknown' }
    }
    await check()
    const reply = await reviews.inspect(query)
    await check()
    return reply
  }
  const byBranch: ReviewProbe['byBranch'] = async (input) => {
    const result: RepositoryResult = await inspect({ ...input, kind: 'review', projectKey })
    if (result.state === 'none' && !input.known) {
      return { state: 'none' }
    }
    if (!('identity' in result)) {
      return unknown()
    }
    const { known } = input
    if (
      known &&
      (known.provider !== result.identity.provider ||
        known.number !== result.identity.number ||
        known.repo.toLowerCase() !== result.identity.repo.toLowerCase())
    ) {
      return unknown()
    }
    return result
  }
  return {
    byBranch,
    async byUrl(url) {
      const known = reviewLink(url)
      if (known) {
        // A work result may supply a URL, never a repository grant. Only an exact
        // provider, repository and number from an approved source can satisfy a wait.
        for (const repoId of repos) {
          const result = await byBranch({ repoId, known, branch: 'HEAD', headCommit: null })
          if ('identity' in result) {
            return result
          }
        }
      }
      return unknown()
    },
    async defaultBase({ repoId }) {
      const result = await inspect({ projectKey, repoId, kind: 'default-base' })
      return result.state === 'base' ? result.baseRef : null
    },
    async branchHead({ repoId, branch }) {
      const result = await inspect({ projectKey, repoId, kind: 'head', branch })
      return result.state === 'head'
        ? { head: result.head }
        : result.state === 'missing'
          ? 'missing'
          : 'unknown'
    },
    async containedInBase({ repoId, commit, baseRef }) {
      const { state } = await inspect({ projectKey, repoId, kind: 'contains', commit, baseRef })
      return state === 'yes' || state === 'no' ? state : 'unknown'
    }
  }
}
