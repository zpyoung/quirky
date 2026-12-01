import { ghExecFileAsync, acquire, release, type LocalGitExecOptions } from './gh-utils'
import { resolveGitHubRepoExecution, type GitHubApiRepository } from './github-api-repository'

/** Fetches a pull request's description, or null when it is unavailable (no resolvable GitHub remote or an unreadable response). */
export async function getPRBody(
  repoPath: string,
  prNumber: number,
  prRepo?: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<string | null> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    prRepo,
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    return null
  }
  await acquire()
  try {
    const { stdout } = await ghExecFileAsync(
      [
        'api',
        `repos/${ownerRepo.owner}/${ownerRepo.repo}/pulls/${prNumber}`,
        '--jq',
        '{body: (.body // "")}'
      ],
      ghOptions
    )
    const parsed: unknown = JSON.parse(stdout)
    if (typeof parsed === 'object' && parsed !== null && 'body' in parsed) {
      return typeof parsed.body === 'string' ? parsed.body : null
    }
    return null
  } finally {
    release()
  }
}
