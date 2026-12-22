import { lstat, readFile } from 'node:fs/promises'
import { removeHostTree } from './host-tree-removal'
import type { ReadPath, StatPath } from './worktree-orphan-gitdir-proof'

type LocalWorktreePathAccess = {
  statPath: StatPath
  readPath: ReadPath
}

export function getLocalWorktreePathAccess(): LocalWorktreePathAccess {
  return {
    statPath: lstat,
    readPath: (path) => readFile(path, 'utf8')
  }
}

export async function removeLocalWorktreePath(targetPath: string): Promise<void> {
  await removeHostTree(targetPath)
}
