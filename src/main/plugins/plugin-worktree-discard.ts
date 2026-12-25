import { join } from 'node:path'
import { z } from 'zod'
import { getRepoExecutionHostId, parseExecutionHostId } from '../../shared/execution-host'
import type {
  WorkspaceDiscardParams,
  WorkspaceDiscardPreviewParams,
  WorkspaceDiscardPreviewResult,
  WorkspaceDiscardRefusal,
  WorkspaceDiscardResult
} from '../../shared/plugins/workspace-discard'
import type { Repo } from '../../shared/repo-types'
import { splitWorktreeId } from '../../shared/worktree/id'
import type { GitWorktreeInfo } from '../../shared/worktree/types'
import { gitExecFileAsync } from '../git/runner'
import { forceDeleteLocalBranch, listWorktreesStrict } from '../git/worktree'
import { normalizeLocalBranchRef } from '../git/worktree-operation-options'
import { areWorktreePathsEqual } from '../git/worktree-path-comparison'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { waitForPendingWorktreeRemoval } from '../worktree-background-removal'
import { operationFile, operationKey } from './plugin-operation-file'
import { rawWorkspaceId } from './plugin-session-workspaces'
import type { WorkspacesPort } from './plugin-workspaces'
import { worktreeMayBeInUse } from './plugin-worktree-activity'
import type { PluginWorktreeRecords } from './plugin-worktree-records'
import { readWorktreeChanges } from './worktree-change-digest'

const GIT_TIMEOUT_MS = 30_000

/** Written before the removal starts, so a repeat after a crash knows what it was removing. */
const discardRow = z.strictObject({
  workspaceId: z.string(),
  headOid: z.string(),
  changeDigest: z.string(),
  deleteBranch: z.boolean(),
  branch: z.string(),
  state: z.enum(['removing', 'discarded']),
  branchKept: z.string().nullable()
})
type DiscardRow = z.infer<typeof discardRow>

function refused(code: WorkspaceDiscardRefusal['code'], reason: string): WorkspaceDiscardRefusal {
  return { status: 'refused', code, reason: reason.slice(0, 1000) || code }
}

function inUse(): WorkspaceDiscardRefusal {
  return refused(
    'active_sessions',
    'An agent, chat or terminal runs in this worktree, or Quirky could not rule it out.'
  )
}

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function registeredWorktree(repo: Repo, path: string): Promise<GitWorktreeInfo | undefined> {
  const listed = await listWorktreesStrict(repo.path, { skipSparseDetection: true })
  return listed.find((tree) => areWorktreePathsEqual(tree.path, path))
}

async function readRefs(repo: Repo, pattern: string): Promise<string[]> {
  const { stdout } = await gitExecFileAsync(
    ['for-each-ref', '--format=%(objectname) %(upstream:remotename)', pattern],
    { cwd: repo.path, timeout: GIT_TIMEOUT_MS }
  )
  return stdout.split('\n').filter(Boolean)
}

/** The branch's commit and whether it was pushed; null when it no longer exists. */
async function readBranch(
  repo: Repo,
  branch: string
): Promise<{ oid: string; pushed: boolean } | null> {
  const [[local], remote] = await Promise.all([
    readRefs(repo, `refs/heads/${branch}`),
    readRefs(repo, `refs/remotes/*/${branch}`)
  ])
  if (!local) {
    return null
  }
  const [oid = '', upstreamRemote] = local.split(' ')
  return { oid, pushed: Boolean(upstreamRemote) || remote.length > 0 }
}

/** Finishes the branch after its worktree is gone, and names it when it stays. */
async function settleBranch(repo: Repo, row: DiscardRow): Promise<string | null> {
  const branch = await readBranch(repo, row.branch)
  if (!branch) {
    return null
  }
  if (!row.deleteBranch || branch.pushed || branch.oid !== row.headOid) {
    return row.branch
  }
  try {
    await forceDeleteLocalBranch(repo.path, row.branch, row.headOid)
    return null
  } catch (error) {
    console.warn('[plugin-workspaces] kept the branch of a discarded worktree', error)
    return row.branch
  }
}

/** `workspaces.discard@1`: removes a worktree a plugin made, with whatever changed in it. */
export function pluginWorktreeDiscard(
  store: Pick<Store, 'getWorktreeMeta'>,
  runtime: QuirkyRuntimeService,
  profileDirectory: string,
  records: PluginWorktreeRecords
): Pick<WorkspacesPort, 'discardPreview' | 'discardWorktree'> {
  const discards = operationFile(
    join(profileDirectory, 'plugin-worktree-discards.json'),
    discardRow
  )
  const running = new Map<string, Promise<unknown>>()

  const localRepo = (worktreeId: string): Repo | undefined => {
    const repoId = splitWorktreeId(worktreeId)?.repoId
    const repo = runtime.listRepos().find((candidate) => candidate.id === repoId)
    return repo && parseExecutionHostId(getRepoExecutionHostId(repo))?.kind === 'local'
      ? repo
      : undefined
  }

  const ownRecord = (pluginKey: string, projectKey: string, worktreeId: string) =>
    records.madeBy(pluginKey, projectKey, worktreeId, store.getWorktreeMeta(worktreeId)?.instanceId)

  const inspect = async (
    pluginKey: string,
    { projectKey, workspaceId }: WorkspaceDiscardPreviewParams
  ): Promise<
    | { refusal: WorkspaceDiscardRefusal }
    | {
        refusal: null
        repo: Repo
        branch: string
        ready: Extract<WorkspaceDiscardPreviewResult, { status: 'ready' }>
      }
  > => {
    const worktreeId = rawWorkspaceId(workspaceId)
    const path = splitWorktreeId(worktreeId)?.worktreePath
    const repo = localRepo(worktreeId)
    const tree = repo && path ? await registeredWorktree(repo, path) : undefined
    if (!repo || !tree) {
      return { refusal: refused('not_found', 'This worktree was not found on this host.') }
    }
    const record = await ownRecord(pluginKey, projectKey, worktreeId)
    if (!record || tree.isMainWorktree || !areWorktreePathsEqual(record.path, tree.path)) {
      return { refusal: refused('not_owned', 'This plugin has no record of making this worktree.') }
    }
    if (normalizeLocalBranchRef(tree.branch) !== record.branch) {
      return {
        refusal: refused('not_owned', `The worktree is no longer on its branch ${record.branch}.`)
      }
    }
    if (await worktreeMayBeInUse(runtime, worktreeId, tree.path)) {
      return { refusal: inUse() }
    }
    const meta = store.getWorktreeMeta(worktreeId)
    const pushed = (await readBranch(repo, record.branch))?.pushed
    if (tree.locked || meta?.isPinned || meta?.linkedPR || meta?.linkedGitLabMR || pushed) {
      return {
        refusal: refused(
          'shared',
          'The worktree is locked or pinned, or its branch was pushed or has a pull request.'
        )
      }
    }
    const changes = await readWorktreeChanges(tree.path, tree.head)
    if (changes.status !== 'read') {
      return {
        refusal:
          changes.status === 'too_large'
            ? refused('too_large', 'More than 2,000 files or 200 MB changed in this worktree.')
            : refused('unreadable', 'Quirky could not compare every change in this worktree.')
      }
    }
    const { changeDigest, changedFiles, ignoredFiles } = changes
    return {
      refusal: null,
      repo,
      branch: record.branch,
      ready: { status: 'ready', headOid: tree.head, changeDigest, changedFiles, ignoredFiles }
    }
  }

  const finish = async (
    key: string,
    repo: Repo,
    row: DiscardRow
  ): Promise<WorkspaceDiscardResult> => {
    const branchKept = await settleBranch(repo, row)
    await discards.set(key, { ...row, state: 'discarded', branchKept })
    return { status: 'discarded', branchKept }
  }

  const remove = (worktreeId: string, confirmBeforeTeardown?: () => Promise<void>) =>
    runtime.removeManagedWorktree(`id:${worktreeId}`, {
      force: true,
      waitForBackgroundRemoval: true,
      ...(confirmBeforeTeardown ? { confirmBeforeTeardown } : {})
    })

  const resume = async (
    key: string,
    pluginKey: string,
    projectKey: string,
    row: DiscardRow
  ): Promise<WorkspaceDiscardResult | null> => {
    const path = splitWorktreeId(row.workspaceId)?.worktreePath
    const repo = localRepo(row.workspaceId)
    if (!repo || !path) {
      return refused('not_found', 'The repository of this worktree was not found on this host.')
    }
    // At the next start Quirky finishes a delete that a crash cut short.
    await waitForPendingWorktreeRemoval(row.workspaceId)?.catch(() => undefined)
    // Quirky forgets a worktree once its removal is done; anything there now is someone else's.
    if (await ownRecord(pluginKey, projectKey, row.workspaceId)) {
      if (await registeredWorktree(repo, path)) {
        return null
      }
      if (await worktreeMayBeInUse(runtime, row.workspaceId, path)) {
        return inUse()
      }
      await remove(row.workspaceId)
    }
    return finish(key, repo, row)
  }

  const discardOnce = async (
    pluginKey: string,
    params: WorkspaceDiscardParams
  ): Promise<WorkspaceDiscardResult> => {
    const key = operationKey(pluginKey, params.projectKey, params.operationId)
    const worktreeId = rawWorkspaceId(params.workspaceId)
    const recorded = await discards.get(key)
    if (recorded) {
      if (
        recorded.workspaceId !== worktreeId ||
        recorded.headOid !== params.expectedHeadOid ||
        recorded.changeDigest !== params.expectedChangeDigest ||
        recorded.deleteBranch !== params.deleteBranch
      ) {
        return refused('removal_failed', 'This operation id was already used for another discard.')
      }
      if (recorded.state === 'discarded') {
        return { status: 'discarded', branchKept: recorded.branchKept }
      }
      const resumed = await resume(key, pluginKey, params.projectKey, recorded)
      if (resumed) {
        return resumed
      }
    }
    const inspectExpected = async () => {
      const found = await inspect(pluginKey, params)
      const isExpected =
        found.refusal ||
        (found.ready.headOid === params.expectedHeadOid &&
          found.ready.changeDigest === params.expectedChangeDigest)
      return isExpected
        ? found
        : { refusal: refused('changed', 'The worktree changed since it was previewed.') }
    }
    const found = await inspectExpected()
    if (found.refusal) {
      return found.refusal
    }
    const { repo, branch } = found
    const row: DiscardRow = {
      workspaceId: worktreeId,
      headOid: params.expectedHeadOid,
      changeDigest: params.expectedChangeDigest,
      deleteBranch: params.deleteBranch,
      branch,
      state: 'removing',
      branchKept: null
    }
    await discards.set(key, row)
    let late: WorkspaceDiscardRefusal | null = null
    try {
      // Removals of one repository queue, so someone can start work here after the check above.
      await remove(worktreeId, async () => {
        late = (await inspectExpected()).refusal
        if (late) {
          throw new Error(late.reason)
        }
      })
    } catch (error) {
      if (await registeredWorktree(repo, splitWorktreeId(worktreeId)?.worktreePath ?? '')) {
        await discards.delete(key)
      }
      return late ?? refused('removal_failed', failure(error))
    }
    return finish(key, repo, row)
  }

  return {
    async discardPreview(pluginKey, params) {
      try {
        const found = await inspect(pluginKey, params)
        return found.refusal ?? found.ready
      } catch (error) {
        return refused('unreadable', failure(error))
      }
    },
    discardWorktree(pluginKey, params) {
      const worktreeId = rawWorkspaceId(params.workspaceId)
      const previous = running.get(worktreeId) ?? Promise.resolve()
      const current = previous.then(() =>
        discardOnce(pluginKey, params).catch((error: unknown) =>
          refused('removal_failed', failure(error))
        )
      )
      running.set(worktreeId, current)
      return current.finally(() => {
        if (running.get(worktreeId) === current) {
          running.delete(worktreeId)
        }
      })
    }
  }
}
