import { parseHostedRemote } from './hosted-remote-url'
import { parseGitRemoteFetchUrls } from '../../shared/git-remote-url-index'
import {
  getDefaultBaseRefAsync,
  gitExecOptions,
  type LocalGitExecOptions
} from './repo-default-base-ref'
import { gitExecFileAsync } from './runner'

const REMOTE_FILE_TARGET_TIMEOUT_MS = 5_000

export type RemoteFileTarget = { remoteUrl: string; ref: string }

/**
 * Picks the hosted remote and ref a "Copy Remote URL" link should point at: the HEAD commit when
 * a hosted remote already has it, else the remote branch the current branch tracks, else the
 * default branch. Null when no hosted remote can serve the file, including non-git folders.
 */
export async function getRemoteFileTarget(
  repoPath: string,
  options: LocalGitExecOptions = {}
): Promise<RemoteFileTarget | null> {
  const run = async (argv: string[]): Promise<string> => {
    try {
      const { stdout } = await gitExecFileAsync(argv, {
        ...gitExecOptions(repoPath, options),
        timeout: REMOTE_FILE_TARGET_TIMEOUT_MS,
        maxBuffer: 1024 * 1024
      })
      return stdout
    } catch {
      return ''
    }
  }
  const urls = parseGitRemoteFetchUrls(await run(['remote', '-v']))
  const hosted = new Map([...urls].filter(([, url]) => parseHostedRemote(url)))
  if (hosted.size === 0) {
    return null
  }
  const target = (remote: string, ref: string): RemoteFileTarget | null => {
    const remoteUrl = hosted.get(remote)
    return remoteUrl && ref ? { remoteUrl, ref } : null
  }

  const sha = (await run(['rev-parse', '--verify', 'HEAD^{commit}'])).trim()
  const branchRef = (await run(['symbolic-ref', '--quiet', 'HEAD'])).trim()
  const [upstreamRemote = '', upstreamRef = ''] = branchRef
    ? (
        await run([
          'for-each-ref',
          '--format=%(upstream:remotename)%00%(upstream:remoteref)',
          branchRef
        ])
      )
        .trimEnd()
        .split('\0')
    : []
  const preference = [...new Set([upstreamRemote, 'origin', ...hosted.keys()])].filter((name) =>
    hosted.has(name)
  )

  if (sha) {
    for (const remote of preference) {
      const containing = await run([
        'for-each-ref',
        `--contains=${sha}`,
        '--format=%(refname)',
        `refs/remotes/${remote}/`
      ])
      const published = containing
        .split('\n')
        .some((ref) => ref && ref !== `refs/remotes/${remote}/HEAD`)
      if (published) {
        return target(remote, sha)
      }
    }
  }

  const upstreamBranch = upstreamRef.startsWith('refs/heads/')
    ? upstreamRef.slice('refs/heads/'.length)
    : ''
  if (upstreamBranch && hosted.has(upstreamRemote)) {
    const tracked = await run([
      'for-each-ref',
      '--format=%(refname)',
      `refs/remotes/${upstreamRemote}/${upstreamBranch}`
    ])
    if (tracked.trim()) {
      return target(upstreamRemote, upstreamBranch)
    }
  }

  const defaultBaseRef = await getDefaultBaseRefAsync(repoPath, options)
  return defaultBaseRef && hosted.has('origin')
    ? target('origin', defaultBaseRef.replace(/^origin\//, ''))
    : null
}
