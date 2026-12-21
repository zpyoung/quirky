type Input = {
  repoId: string
  oldWorktreePath: string
  worktreeIdSuffix?: string
  newPath: string
  platform: string
  isRemote: boolean
}

type Output = { plan: { oldPath: string; newPath: string; newWorktreeId: string } | null }

function parentOf(path: string): string {
  let end = path.length
  while (end > 1 && path[end - 1] === '/') {
    end -= 1
  }
  const slash = path.lastIndexOf('/', end - 1)
  if (slash === -1) {
    return '.'
  }
  if (slash === 0) {
    return '/'
  }
  let parentEnd = slash
  while (parentEnd > 1 && path[parentEnd - 1] === '/') {
    parentEnd -= 1
  }
  return path.slice(0, parentEnd)
}

/** Standalone twin of the worktree folder rename planning; a worker cannot import it. */
export function run(input: Input): Output {
  if (
    input.isRemote ||
    input.platform === 'win32' ||
    input.newPath === '' ||
    input.newPath === input.oldWorktreePath ||
    parentOf(input.newPath) !== parentOf(input.oldWorktreePath)
  ) {
    return { plan: null }
  }
  return {
    plan: {
      oldPath: input.oldWorktreePath,
      newPath: input.newPath,
      newWorktreeId: `${input.repoId}::${input.newPath}${input.worktreeIdSuffix ?? ''}`
    }
  }
}
