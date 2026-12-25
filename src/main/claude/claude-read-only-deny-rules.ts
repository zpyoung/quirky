import { readdir, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { isPathInsideOrEqual } from '../../shared/cross-platform-path'

/** They go to Claude in one launch argument, which has a size limit. */
const MAX_RULES = 1000

/** The path as a pattern that matches only itself. */
export function literalGlob(path: string): string {
  return path.replace(/[\\*?[\]{}()!+@]/g, '\\$&')
}

const readRule = (path: string) => `Read(/${literalGlob(path)})`
const readFolderRule = (path: string) => `Read(/${literalGlob(path)}/**)`

/** A deny rule beats every allow rule, so a folder that holds the workspace can't be denied whole:
 *  what lies beside the way down to the workspace is. */
async function rulesBeside(folder: string, workspace: string): Promise<string[]> {
  const rules: string[] = []
  let current = folder
  for (const name of relative(folder, workspace).split(sep).filter(Boolean)) {
    for (const entry of await readdir(current, { withFileTypes: true }).catch(() => [])) {
      if (entry.name !== name) {
        const path = join(current, entry.name)
        // A link may lead to either.
        rules.push(
          ...(entry.isDirectory() ? [] : [readRule(path)]),
          ...(entry.isFile() ? [] : [readFolderRule(path)])
        )
      }
    }
    current = join(current, name)
  }
  return rules
}

/** Claude's own rules against its file tools reading in `folders`, but never against the workspace.
 *  They name what exists at the start; the tool hook refuses the rest. */
export async function claudeReadOutsideDenyRules(
  workspace: string,
  folders: readonly string[]
): Promise<string[]> {
  const real = (path: string) => realpath(path).catch(() => path)
  const own = await real(workspace)
  const denied = await Promise.all(folders.map(real))
  const above = denied.filter((folder) => isPathInsideOrEqual(folder, own))
  const whole = denied.filter((folder) => !above.includes(folder)).map(readFolderRule)
  const beside = await Promise.all(above.map((folder) => rulesBeside(folder, own)))
  return [...new Set([...whole, ...beside.flat()])].slice(0, MAX_RULES)
}
