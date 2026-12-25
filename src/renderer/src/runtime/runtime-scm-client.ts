import type { GitCommitCompareResult, GitDiffResult } from '../../../shared/git-diff-compare-types'
import type { GitScmOperation, GitScmReply, GitScmTarget } from '../../../shared/git-graph-types'
import type { GitHistoryResult } from '../../../shared/git-history-types'
import { GIT_WRITE_RPC_TIMEOUT_MS } from '../../../shared/git-write-rpc-timeout'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { callRuntimeRpc } from './runtime-rpc-client'
import { toRuntimeWorktreeSelector } from './runtime-worktree-selector'
import { translate } from '@/i18n/i18n'

export type ScmClient = {
  owner: RuntimeClientTarget
  scope: GitScmTarget
}

export class ScmHostUpdateRequiredError extends Error {
  constructor() {
    super(
      translate(
        'scmGraph.updateHost',
        'Update the workspace host to use this Source Control action.'
      )
    )
  }
}

export async function callScm(
  client: ScmClient,
  command: GitScmOperation,
  signal?: AbortSignal
): Promise<GitScmReply> {
  const { owner, scope } = client
  const target =
    'worktree' in scope ? { worktree: toRuntimeWorktreeSelector(scope.worktree) } : scope
  const mutates =
    command.kind === 'switch' ||
    command.kind === 'commit-action' ||
    command.kind === 'commit' ||
    command.kind === 'stage' ||
    command.kind === 'unstage'
  const options = { timeoutMs: mutates ? GIT_WRITE_RPC_TIMEOUT_MS : 30_000, signal }
  try {
    return await callRuntimeRpc<GitScmReply>(
      owner,
      mutates ? 'git.scmMutate' : 'git.scm',
      { target, command },
      options
    )
  } catch (error) {
    if (
      !error ||
      typeof error !== 'object' ||
      !('code' in error) ||
      error.code !== 'method_not_found'
    ) {
      switch (error instanceof Error ? error.message : undefined) {
        case 'HEAD changed. Refresh Source Control before trying again.':
          throw new Error(
            translate(
              'scmGraph.headChanged',
              'HEAD changed. Refresh Source Control before trying again.'
            ),
            { cause: error }
          )
        case 'HEAD changed while it was being read. Refresh and try again.':
          throw new Error(
            translate(
              'scmGraph.headReadChanged',
              'HEAD changed while it was being read. Refresh and try again.'
            ),
            { cause: error }
          )
        case 'This Git Graph snapshot expired. Refresh Git Graph to continue.':
          throw new Error(
            translate(
              'scmGraph.snapshotExpired',
              'This Git Graph snapshot expired. Refresh Git Graph to continue.'
            ),
            { cause: error }
          )
      }
      throw error
    }
  }
  if (mutates) {
    throw new ScmHostUpdateRequiredError()
  }
  if ('worktree' in target) {
    const { worktree } = target
    if (command.kind === 'graph' && !command.ref && !command.cursor) {
      const history = await callRuntimeRpc<GitHistoryResult>(
        owner,
        'git.history',
        { worktree, limit: 200 },
        options
      )
      return {
        kind: 'graph',
        page: { items: history.items, currentRef: history.currentRef, nextCursor: null }
      }
    }
    if (command.kind === 'details') {
      const compare = await callRuntimeRpc<GitCommitCompareResult>(
        owner,
        'git.commitCompare',
        { worktree, commitId: command.commit },
        options
      )
      return { kind: 'details', compare, message: '' }
    }
    if (command.kind === 'commit-diff') {
      const diff = await callRuntimeRpc<GitDiffResult>(
        owner,
        'git.commitDiff',
        {
          worktree,
          commitOid: command.commit,
          parentOid: command.parent,
          filePath: command.filePath,
          oldPath: command.oldPath
        },
        options
      )
      return { kind: 'file-diff', diff }
    }
  }
  throw new ScmHostUpdateRequiredError()
}
