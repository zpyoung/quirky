import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import { createLandingRepositoryFixture, git } from './objective-git-test-fixtures'
import { folderTarget, gitTarget } from './objective-workspace-target-test-fixtures'

/** An enrolled folder or repository, and a runtime that makes real Git worktrees next to it. */
export async function createRuntimeWorkspace(options: {
  workspace: 'folder' | 'git'
  temporaryDirectories: string[]
}) {
  const storage = await mkdtemp(join(tmpdir(), 'quirky-dependency-storage-'))
  options.temporaryDirectories.push(storage)
  let enrolled: ObjectiveWorkspaceTarget
  if (options.workspace === 'git') {
    const fixture = await createLandingRepositoryFixture(options.temporaryDirectories, {
      tempPrefix: 'quirky-dependency-git-',
      userName: 'Objective Integration',
      userEmail: 'objective@example.test'
    })
    await git(fixture.root, ['checkout', '-b', 'feature/dependency'])
    enrolled = fixture.target
  } else {
    const folder = await mkdtemp(join(tmpdir(), 'quirky-dependency-folder-'))
    options.temporaryDirectories.push(folder)
    await mkdir(join(folder, 'src'))
    await writeFile(join(folder, 'src', 'result.txt'), 'initial\n')
    enrolled = folderTarget(folder)
  }
  const root = enrolled.workspacePath
  const worktreeId = options.workspace === 'git' ? `repo::${root}` : null
  let created = 0
  const worktrees = new Map<string, { path: string; head: string; comment: string }>()
  const targetFor = (id: string): ObjectiveWorkspaceTarget => {
    const child = worktrees.get(id)
    if (!child) {
      throw new Error('selector_not_found')
    }
    return gitTarget(child.path, { id, repoId: 'repo', isMainWorktree: false, prunable: false })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of QuirkyRuntimeService; the objective only creates, lists, removes and resolves worktrees through it.
  const runtime = {
    resolveRuntimeGitTarget: async (selector: string) =>
      selector === `id:${worktreeId}`
        ? enrolled.gitTarget
        : targetFor(selector.slice('id:'.length)).gitTarget,
    resolveRuntimeFileTarget: async () => ({
      executionHostId: 'local',
      worktree: { path: root, repoId: 'repo' }
    }),
    createManagedWorktree: async (request: { baseBranch: string; comment: string }) => {
      created += 1
      const path = join(dirname(root), `dispatch-worktree-${created}`)
      await git(root, ['worktree', 'add', '-b', `dispatch-${created}`, path, request.baseBranch])
      const worktree = { path, head: request.baseBranch, comment: request.comment }
      worktrees.set(`repo::${path}`, worktree)
      return { worktree: { id: `repo::${path}`, ...worktree } }
    },
    listManagedWorktrees: async () => ({
      worktrees: [...worktrees].map(([id, worktree]) => ({ id, displayName: id, ...worktree }))
    }),
    removeManagedWorktree: async (selector: string) => {
      const id = selector.slice('id:'.length)
      await git(root, ['worktree', 'remove', '--force', targetFor(id).workspacePath])
      worktrees.delete(id)
      return {}
    },
    // without orchestration rows a worker only counts as stopped once the kernel released it
    getOrchestrationDb: () => ({
      getWorkerDispatch: () => undefined,
      getDispatchContextById: () => undefined
    })
  } as unknown as QuirkyRuntimeService
  return { storage, enrolled, root, worktreeId, worktrees, targetFor, runtime }
}
