import type { GitScmHead } from '../../shared/git-graph-types'
import { gitOptionsForWorktree, type GitRuntimeOptions } from './git-runtime-options'
import { gitExecFileAsync } from './runner'

export async function readGitScmHead(cwd: string, options: GitRuntimeOptions): Promise<GitScmHead> {
  const exec = gitOptionsForWorktree(cwd, options)
  const readRef = async (): Promise<string | null> => {
    try {
      const { stdout } = await gitExecFileAsync(['symbolic-ref', '--quiet', 'HEAD'], exec)
      return stdout.trim()
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
        return null
      }
      throw error
    }
  }
  const ref = await readRef()
  let oid: string | null
  try {
    const { stdout } = await gitExecFileAsync(['rev-parse', '--verify', '--quiet', 'HEAD'], exec)
    oid = stdout.trim()
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 1) {
      throw error
    }
    oid = null
  }
  if (ref !== (await readRef())) {
    throw new Error('HEAD changed while it was being read. Refresh and try again.')
  }
  return { ref, oid }
}
