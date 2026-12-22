import type { GitScmOperation, GitScmReply } from '../../shared/git-graph-types'
import { getGitGraphPage } from '../git/git-graph'
import { gitOptionsForWorktree, type GitRuntimeOptions } from '../git/git-runtime-options'
import { readGitScmHead } from '../git/git-scm-head'
import { runGitGraphCommitAction, switchGitScmBranch } from '../git/guarded-scm-mutations'
import { readGitPausedOperation } from '../git/source-control/git-paused-operation'
import { gitExecFileAsync } from '../git/runner'
import type { LocalGitProvider } from '../providers/local-git-provider'
import { assertGitDiffWithinTransportBudget } from '../../shared/git-diff-transport-budget'
import { normalizeRuntimeGitRelativePath } from './runtime-git-command-target'

export async function runRuntimeScmOperation(
  cwd: string,
  provider: LocalGitProvider,
  command: Exclude<GitScmOperation, { kind: 'repositories' }>,
  options: GitRuntimeOptions & { assertCheckoutIdle?: () => Promise<void> },
  maxContentBytes?: number
): Promise<GitScmReply> {
  const exec = gitOptionsForWorktree(cwd, { ...options, admissionTier: 'interactive' })
  const normalize = (filePath: string) => normalizeRuntimeGitRelativePath(filePath, cwd)
  switch (command.kind) {
    case 'graph':
      return { kind: 'graph', page: await getGitGraphPage(cwd, command, options) }
    case 'branches': {
      const [{ branches }, refs, head] = await Promise.all([
        provider.listLocalBranches(cwd),
        gitExecFileAsync(
          ['for-each-ref', '--format=%(refname:strip=2)%09%(symref)', 'refs/remotes'],
          exec
        ),
        readGitScmHead(cwd, options)
      ])
      const remote = refs.stdout.split('\n').flatMap((line) => {
        const [name, symbolic] = line.split('\t')
        return name && !symbolic ? [name] : []
      })
      return {
        kind: 'branches',
        current: head.ref?.slice('refs/heads/'.length) ?? null,
        head,
        local: branches,
        remote
      }
    }
    case 'details': {
      const compare = await provider.getCommitCompare(cwd, command.commit)
      if (compare.summary.status !== 'ready') {
        return { kind: 'details', compare, message: '' }
      }
      const { stdout } = await gitExecFileAsync(
        [
          'show',
          '--no-show-signature',
          '--no-patch',
          '--format=%B',
          compare.summary.commitOid,
          '--'
        ],
        exec
      )
      return { kind: 'details', compare, message: stdout.trimEnd() }
    }
    case 'status':
      return { kind: 'status', status: await provider.getStatus(cwd, { includeLineStats: false }) }
    case 'paused-operation':
      return { kind: 'paused-operation', operation: await readGitPausedOperation(cwd, options) }
    case 'file-diff':
    case 'commit-diff': {
      const filePath = normalize(command.filePath)
      const oldPath = command.oldPath ? normalize(command.oldPath) : undefined
      const diff =
        command.kind === 'file-diff'
          ? await provider.getDiff(cwd, filePath, command.staged, undefined, {
              oldPath,
              signal: options.signal
            })
          : await provider.getCommitDiff(cwd, {
              filePath,
              oldPath,
              commitOid: command.commit,
              parentOid: command.parent
            })
      return { kind: 'file-diff', diff: assertGitDiffWithinTransportBudget(diff, maxContentBytes) }
    }
    case 'stage':
      await provider.stageFile(cwd, normalize(command.filePath))
      break
    case 'unstage':
      await provider.unstageFile(cwd, normalize(command.filePath))
      break
    case 'commit': {
      const result = await provider.commit(cwd, command.message)
      if (!result.success) {
        throw new Error(result.error ?? 'Git did not create a commit.')
      }
      break
    }
    case 'commit-action':
      await runGitGraphCommitAction(
        cwd,
        command.commit,
        command.action,
        command.expectedHead,
        options
      )
      break
    case 'switch':
      await switchGitScmBranch(cwd, command.branch, command.mode, options, command.expectedHead)
      break
  }
  return { kind: 'done' }
}
