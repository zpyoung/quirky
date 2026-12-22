import { access, constants, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/** The file a plugin's command runs: a path with a slash against `rootDir`, a bare name as the first
 *  match on `pathValue`, not its real path. Null when there is no executable file there. */
export async function resolveCommandPath(
  command: string,
  rootDir: string,
  pathValue: string | undefined
): Promise<string | null> {
  if (command.includes('/')) {
    const absolute = isAbsolute(command) ? command : resolve(rootDir, command)
    return (await isExecutableFile(absolute)) ? absolute : null
  }
  for (const dir of (pathValue ?? '').split(':')) {
    if (dir && (await isExecutableFile(join(dir, command)))) {
      return join(dir, command)
    }
  }
  return null
}
