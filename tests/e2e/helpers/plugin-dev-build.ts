import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Whether the dev build stored under this hash already holds an edit. The watcher can finish a build
 * between two saves, so a test that saves several files waits for the build holding its last save.
 */
export async function devBuildIncludes(
  root: string,
  hash: string,
  edit: string | RegExp
): Promise<boolean> {
  const entries = await readdir(join(root, '.quirky', 'builds', hash), {
    recursive: true,
    withFileTypes: true
  }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue
    }
    const text = await readFile(join(entry.parentPath, entry.name), 'utf8')
    if (typeof edit === 'string' ? text.includes(edit) : edit.test(text)) {
      return true
    }
  }
  return false
}
