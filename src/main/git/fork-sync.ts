import { normalizeGitErrorMessage } from '../../shared/git-remote-error'
import {
  syncForkDefaultBranch,
  type GitForkSyncExpectedUpstream,
  type GitForkSyncResult
} from '../../shared/git-fork-sync'
import type { GitRuntimeOptions } from './git-runtime-options'
import { gitOptionsForWorktree } from './git-runtime-options'
import { gitExecFileAsync } from './runner'
import { abortSignalWithTimeout } from '../lib/abort-signal-with-timeout'
import { gitHubSshConfigHostAlias, userlessScpHost } from '../github/github-remote-identity-parsing'
import { resolveSshConfigHostname } from '../github/github-ssh-host-alias-resolution'

export type GitSyncForkOptions = GitRuntimeOptions & {
  resolveForkParent?: (
    originPath: string,
    signal: AbortSignal
  ) => Promise<GitForkSyncExpectedUpstream | null>
}

export async function gitSyncForkDefaultBranch(
  worktreePath: string,
  expectedUpstream: GitForkSyncExpectedUpstream,
  options: GitSyncForkOptions = {}
): Promise<GitForkSyncResult> {
  // Compose the caller's cancel signal with the 60s timeout so neither is lost —
  // the caller's signal was previously clobbered by the timeout controller.
  const signal = abortSignalWithTimeout(options.signal, 60_000)
  const { resolveForkParent } = options
  try {
    return await syncForkDefaultBranch(
      (args) =>
        gitExecFileAsync(args, {
          ...gitOptionsForWorktree(worktreePath, options),
          timeout: 60_000,
          signal
        }),
      {
        expectedUpstream,
        // Same alias expansion that stamped the saved upstream host; ssh -G runs only on a mismatch.
        resolveSshHost: async (remoteUrl) => {
          const alias = gitHubSshConfigHostAlias(remoteUrl) ?? userlessScpHost(remoteUrl)
          if (!alias) {
            return null
          }
          const context = { repoPath: worktreePath, wslDistro: options.wslDistro }
          return (await resolveSshConfigHostname(alias, context)).hostname
        },
        ...(resolveForkParent
          ? { resolveForkParent: (originPath) => resolveForkParent(originPath, signal) }
          : {})
      }
    )
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'push'))
  }
}
