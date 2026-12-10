import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { isENOENT } from '../ipc/filesystem-path-containment'
import { gitExecFileAsync } from './runner'

/** The exclude file's new text, or null when it already lists the line. */
export function withExcludeLine(existing: string | null, line: string): string | null {
  if (existing?.split(/\r?\n/).includes(line)) {
    return null
  }
  const prefix = existing === null || existing === '' || existing.endsWith('\n') ? '' : '\n'
  return `${existing ?? ''}${prefix}${line}\n`
}

async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isENOENT(error)) {
      return null
    }
    throw error
  }
}

/**
 * Keeps a path out of a local checkout's status through the repository's private exclude file,
 * never its tracked `.gitignore`. A linked worktree shares the exclude file of its common
 * directory. A folder git cannot read as a checkout is left alone; a failed write throws.
 */
export async function excludeFromGitLocally(workspaceRoot: string, line: string): Promise<void> {
  let reported: string
  try {
    const { stdout } = await gitExecFileAsync(['rev-parse', '--git-path', 'info/exclude'], {
      cwd: workspaceRoot
    })
    reported = stdout.trim()
  } catch {
    return
  }
  if (!reported) {
    return
  }
  const excludePath = isAbsolute(reported) ? reported : join(workspaceRoot, reported)
  const updated = withExcludeLine(await readIfPresent(excludePath), line)
  if (updated === null) {
    return
  }
  await mkdir(dirname(excludePath), { recursive: true })
  await writeFile(excludePath, updated)
}
