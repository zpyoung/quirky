import { lstat, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readGitCommandFailureStderr } from '../../shared/git-command-failure-text'
import { isPathInsideOrEqual } from '../../shared/cross-platform-path'
import { gitExecFileAsync } from './runner'

export async function hasConfirmedNoCheckoutAtRoot(path: string): Promise<boolean> {
  if (!(await stat(path).catch(() => undefined))?.isDirectory()) {
    return false
  }
  let root: string | undefined
  try {
    const { stdout } = await gitExecFileAsync(['rev-parse', '--show-toplevel'], {
      cwd: path,
      timeout: 5000
    })
    root = stdout.replace(/\r?\n$/, '')
    if (!root) {
      return false
    }
  } catch (error) {
    if (
      !/^fatal: not a git repository \(or any (?:of the parent directories\): \.git\s*$|parent up to mount point )/m.test(
        readGitCommandFailureStderr(error) ?? ''
      )
    ) {
      return false
    }
  }
  const [marker, head, objects, refs] = await Promise.all(
    ['.git', 'HEAD', 'objects', 'refs'].map(async (name) => {
      try {
        await lstat(join(path, name))
        return true
      } catch (error) {
        return !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
      }
    })
  )
  if (marker || head || (objects && refs)) {
    return false
  }
  if (root === undefined) {
    return true
  }
  const [absoluteRoot, absolutePath] = await Promise.all([realpath(root), realpath(path)]).catch(
    () => []
  )
  return (
    !!absoluteRoot &&
    !!absolutePath &&
    absoluteRoot !== absolutePath &&
    isPathInsideOrEqual(absoluteRoot, absolutePath)
  )
}
