import { randomUUID } from 'node:crypto'
import { cp, mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { DatasetProblem } from './case-store'
import type { RepositoryBases } from './participant-repository'

// The host ends a command after 30 seconds.
const EXPORT_SECONDS = 25
// Runs in a temporary worktree of the commit, so the person's own checkout is never touched.
const EXPORT_FILES = `set -e
[ "$(git rev-parse HEAD)" = "$BASE_COMMIT" ]
git rev-parse 'HEAD^{tree}'
if [ -n "$BASE_DIRECTORY" ]; then git checkout-index --all --prefix="$BASE_DIRECTORY/"; fi`

type BaseContext = Pick<Context, 'executionSnapshots' | 'projects'>

async function localWorkspace(
  context: BaseContext,
  projectKey: string,
  repoId: string
): Promise<string> {
  const { projects, worktrees } = await context.projects.catalog()
  const owner = projects.find(({ id }) => `project:${id}` === projectKey)
  const tree = worktrees.find(
    (item) =>
      item.repoId === repoId &&
      owner &&
      (item.projectId ? item.projectId === owner.id : owner.sourceRepoIds.includes(repoId))
  )
  if (!tree) {
    throw new DatasetProblem('repository_unavailable', repoId)
  }
  return `worktree:${tree.id}`
}

async function readCommit(
  context: BaseContext,
  projectKey: string,
  repoId: string,
  commit: string,
  directory: string
): Promise<string> {
  const run = await context.executionSnapshots.run({
    operationId: `evaluation-${randomUUID()}`,
    projectKey,
    workspaceId: await localWorkspace(context, projectKey, repoId),
    baseRef: commit,
    env: { BASE_COMMIT: commit, BASE_DIRECTORY: directory },
    command: EXPORT_FILES,
    timeoutSeconds: EXPORT_SECONDS
  })
  if (run.status === 'unavailable') {
    throw new DatasetProblem('base_unavailable', run.reason)
  }
  const tree = run.stdout.trim()
  if (run.exitCode !== 0 || run.timedOut || !/^[0-9a-f]{40,64}$/.test(tree)) {
    throw new DatasetProblem('base_unavailable', run.stderr.slice(-2000) || null)
  }
  return tree
}

/** The digest of a commit's files, which a rebuilt base must match. */
export function readBaseTree(
  context: BaseContext,
  projectKey: string,
  repoId: string,
  commit: string
): Promise<string> {
  return readCommit(context, projectKey, repoId, commit, '')
}

/** Copies files only. History, remotes and the path of the checkout stay behind. */
export function snapshotBases(context: BaseContext, projectKey: string): RepositoryBases {
  return {
    async export(repoId, commit, directory) {
      await readCommit(context, projectKey, repoId, commit, directory)
      const local = await readdir(directory).catch(() => [])
      if (local.length === 0) {
        throw new DatasetProblem('base_unavailable', 'not_on_this_computer')
      }
    }
  }
}

/** Reads each base once, because hidden tests may outlast the call that is allowed to read it. */
export async function withStoredBase<T>(
  bases: RepositoryBases,
  base: { repoId: string; commit: string } | null,
  work: (stored: RepositoryBases) => Promise<T>
): Promise<T> {
  if (!base) {
    return work(bases)
  }
  const directory = join(tmpdir(), `quirky-base-${randomUUID()}`)
  await mkdir(directory, { mode: 0o700 })
  try {
    await bases.export(base.repoId, base.commit, directory)
    return await work({
      export: async (_repoId, _commit, target) => {
        await cp(directory, target, { recursive: true, verbatimSymlinks: true })
      }
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
