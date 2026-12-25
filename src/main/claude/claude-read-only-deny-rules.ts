import { readdir, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isPathInsideOrEqual } from '../../shared/cross-platform-path'

/** They go to Claude in one launch argument, which has a size limit. */
const MAX_RULES = 1000

/** The path as a pattern that matches only itself. */
export function literalGlob(path: string): string {
  return path.replace(/[\\*?[\]{}()!+@]/g, '\\$&')
}

/** Claude matches neither a backslash nor the last space of a folder's name, escaped or not. */
const UNMATCHABLE = /\\| (?=\/|$)/g

/** The path as a pattern, with `?` for what Claude can't match, unless that would match a way to the
 *  workspace as well. */
function denyGlob(path: string, ways: readonly string[]): string {
  const loose = path.replace(UNMATCHABLE, '\0')
  const matches = (way: string) =>
    `${loose}/`.split('').every((unit, at) => unit === '\0' || unit === `${way}/`[at])
  return ways.some(matches) ? literalGlob(path) : loose.split('\0').map(literalGlob).join('?')
}

const real = (path: string) => realpath(path).catch(() => path)

/** The workspace as the chat was given it and as it really is, and each folder and link on the way. */
async function waysTo(workspace: string): Promise<string[]> {
  const ways = [workspace, await real(workspace)]
  for (let path = workspace; path !== dirname(path); path = dirname(path)) {
    ways.push(join(await real(dirname(path)), basename(path)))
  }
  return ways
}

/** Claude's own rules against its file tools reading in `folders`, but never against the workspace.
 *  They name what exists at the start; the tool hook refuses the rest. */
export async function claudeReadOutsideDenyRules(
  workspace: string,
  folders: readonly string[]
): Promise<string[]> {
  const own = await real(workspace)
  const ways = await waysTo(workspace)
  const leadsToWorkspace = (path: string) => ways.some((way) => isPathInsideOrEqual(path, way))
  const fileRule = (path: string) => `Read(/${denyGlob(path, ways)})`
  const folderRule = (path: string) => `Read(/${denyGlob(path, ways)}/**)`

  /** A deny rule beats every allow rule, so a folder that holds the workspace can't be denied whole:
   *  what lies beside the way down to the workspace is. */
  const rulesFor = async (folder: string): Promise<string[]> => {
    if (folder === own) {
      return []
    }
    if (!leadsToWorkspace(folder)) {
      return [folderRule(folder)]
    }
    const rules: string[] = []
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) {
        rules.push(...(await rulesFor(path)))
      } else if (!entry.isSymbolicLink()) {
        rules.push(fileRule(path))
      } else {
        const target = await real(path)
        // Claude follows a link in a rule, so this one would close the workspace too.
        if (!leadsToWorkspace(target) && !isPathInsideOrEqual(own, target)) {
          rules.push(fileRule(path), folderRule(path))
        }
      }
    }
    return rules
  }

  const denied = await Promise.all(folders.map(real))
  const above = denied.filter(leadsToWorkspace)
  const whole = denied.filter((folder) => !above.includes(folder))
  const rules = await Promise.all([...whole, ...above].map(rulesFor))
  return [...new Set(rules.flat())].slice(0, MAX_RULES)
}
