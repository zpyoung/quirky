import { realpath, readdir, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import {
  resolveFolderWorkspaceHost,
  findFolderWorkspaceCandidateRepos
} from '../../shared/folder-workspace-execution-host'
import { isDescendantOrEqual } from '../ipc/filesystem-path-containment'
import { gitExecFileAsync } from '../git/runner'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import type { RuntimeStore } from './runtime-store-contract'
import { normalizeRuntimeRelativePath } from './runtime-relative-paths'

function folderCatalog(store: RuntimeStore) {
  return {
    folderWorkspaces: store.getFolderWorkspaces?.() ?? [],
    projectGroups: store.getProjectGroups?.() ?? [],
    repos: store.getRepos()
  }
}

async function folderRoot(store: RuntimeStore, id: string) {
  const catalog = folderCatalog(store)
  const owner = resolveFolderWorkspaceHost(catalog, id)
  if (owner.kind === 'ssh') {
    throw new SshHostNotServedError(owner.targetId)
  }
  const folder = catalog.folderWorkspaces.find((entry) => entry.id === id && !entry.isArchived)
  if (owner.kind !== 'local' || !folder) {
    throw new Error('This folder workspace is not available on this host.')
  }
  return { root: await realpath(folder.folderPath), catalog }
}

async function gitWorkingRoot(path: string): Promise<string> {
  const { stdout } = await gitExecFileAsync(['rev-parse', '--show-toplevel'], { cwd: path })
  return realpath(stdout.replace(/\r?\n$/, ''))
}

export async function resolveFolderScmFile(
  store: RuntimeStore,
  id: string,
  filePath: string
): Promise<{ gitRoot: string; filePath: string } | null> {
  const { root } = await folderRoot(store, id)
  const normalized = normalizeRuntimeRelativePath(filePath, root)
  if (!normalized) {
    return null
  }
  const path = join(root, normalized)
  try {
    const parent = await realpath(dirname(path))
    if (!isDescendantOrEqual(parent, root)) {
      return null
    }
    const gitRoot = await gitWorkingRoot(parent)
    if (!isDescendantOrEqual(gitRoot, root) || !isDescendantOrEqual(parent, gitRoot)) {
      return null
    }
    // Resolve the parent but not the last segment: blame reads the committed blob of a symlink, not its target.
    return {
      gitRoot,
      filePath: join(relative(gitRoot, parent), normalized.slice(normalized.lastIndexOf('/') + 1))
    }
  } catch {
    return null
  }
}

export async function resolveFolderScmRepository(
  store: RuntimeStore,
  id: string,
  path: string
): Promise<string> {
  if (!isAbsolute(path) || path.includes('\0')) {
    throw new Error('Select a Git repository in this folder workspace.')
  }
  const { root, catalog } = await folderRoot(store, id)
  const target = await realpath(path)
  if (!isDescendantOrEqual(target, root)) {
    const registered = findFolderWorkspaceCandidateRepos(catalog, id).find(
      (repo) =>
        repo.kind !== 'folder' &&
        repo.path === path &&
        getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
    if (!registered) {
      throw new Error('This repository is outside the folder workspace.')
    }
  }
  if ((await gitWorkingRoot(target)) !== target) {
    throw new Error('Select the root of a Git working tree.')
  }
  return target
}

async function hasGitMarker(path: string): Promise<boolean> {
  try {
    const marker = await stat(join(path, '.git'))
    return marker.isFile() || marker.isDirectory()
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

export async function listFolderScmRepositories(
  store: RuntimeStore,
  id: string
): Promise<string[]> {
  const { root, catalog } = await folderRoot(store, id)
  const registered = findFolderWorkspaceCandidateRepos(catalog, id).filter(
    (repo) => repo.kind !== 'folder' && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
  )
  const paths = new Set(registered.map((repo) => repo.path))
  if (await hasGitMarker(root)) {
    paths.add(root)
  }
  // Inspect one level of unregistered folders, never walk a dependency tree looking for Git markers.
  const children = await readdir(root, { withFileTypes: true })
  for (const child of children) {
    if (!child.isDirectory() || child.name.startsWith('.')) {
      continue
    }
    const path = join(root, child.name)
    if (await hasGitMarker(path)) {
      paths.add(path)
    }
  }
  return [...paths].sort((a, b) => a.localeCompare(b))
}
