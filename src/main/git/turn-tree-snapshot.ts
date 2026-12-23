import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TurnChangesFile } from '../../shared/agent-session-journal-v1-items'
import { isWorkspaceIgnored } from '../native-chat/checkpoints/git-checkpoint-repo-probe'
import { writeSeededTurnTree } from '../native-chat/turn-review/snapshots/seeded-turn-tree'
import { extractExecError } from './exec-error'
import { gitExecFileAsync } from './runner'

/** `head` is the commit HEAD named when the tree was written; absent before the first commit. */
export type WorkspaceTreeSnapshot =
  | { tree: string; head?: string }
  | { notGit: true }
  | { failed: string }

const NOT_A_REPOSITORY = /not a git repository/i
const TREE_ID = /^[0-9a-f]{40,64}$/
const DIFF_MAX_BUFFER = 64 * 1024 * 1024

function failureText(error: unknown): string {
  const { stderr } = extractExecError(error)
  return stderr.trim().split('\n')[0] || (error instanceof Error ? error.message : String(error))
}

/**
 * Writes a tree object for the whole working tree (tracked and untracked files, honoring
 * `.gitignore`) and returns its id. The tree is built in a temporary index seeded from HEAD, so
 * the real index, HEAD and refs are never touched; only objects are added. Never throws.
 *
 * A directory below its repository's top level is `notGit` unless `subfolder` is set. With it, only
 * that folder's changes are taken on top of HEAD; a folder the repository ignores stays `notGit`.
 * `listTreeChanges` run from the same folder reports the paths relative to it.
 *
 * With `seedIndex` the temporary index starts as a copy of the user's, so unchanged files are not
 * hashed again; the full way is taken whenever that copy cannot be relied on.
 */
export async function snapshotWorkspaceTree(
  cwd: string,
  options: { subfolder?: boolean; seedIndex?: boolean } = {}
): Promise<WorkspaceTreeSnapshot> {
  let scratch: string | null = null
  try {
    let inside: string
    try {
      inside = (
        await gitExecFileAsync(['rev-parse', '--is-inside-work-tree', '--show-prefix'], { cwd })
      ).stdout
    } catch (error) {
      return NOT_A_REPOSITORY.test(extractExecError(error).stderr)
        ? { notGit: true }
        : { failed: failureText(error) }
    }
    const [isWorkTree, prefix = ''] = inside.split('\n')
    const folder = prefix.trim()
    if (
      isWorkTree?.trim() !== 'true' ||
      (folder !== '' && (!options.subfolder || (await isWorkspaceIgnored({ cwd }, folder))))
    ) {
      return { notGit: true }
    }
    scratch = await mkdtemp(join(tmpdir(), 'quirky-turn-tree-'))
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') }
    const head = await gitExecFileAsync(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd })
      .then(({ stdout }) => stdout.trim())
      .catch(() => '')
    if (options.seedIndex && TREE_ID.test(head)) {
      const seeded = await writeSeededTurnTree({ cwd, head, folder, scratch })
      if (seeded !== null && TREE_ID.test(seeded)) {
        return { tree: seeded, head }
      }
    }
    if (head !== '') {
      await gitExecFileAsync(['read-tree', head], { cwd, env })
    }
    // without a pathspec, -A stages the whole repository even from a subfolder
    await gitExecFileAsync(['add', '-A', ...(folder === '' ? [] : ['--', '.'])], { cwd, env })
    const tree = (await gitExecFileAsync(['write-tree'], { cwd, env })).stdout.trim()
    if (!TREE_ID.test(tree)) {
      return { failed: 'git write-tree returned no tree id' }
    }
    return TREE_ID.test(head) ? { tree, head } : { tree }
  } catch (error) {
    return { failed: failureText(error) }
  } finally {
    if (scratch !== null) {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

const RAW_STATUS: Readonly<Record<string, TurnChangesFile['status']>> = {
  A: 'added',
  C: 'added',
  D: 'deleted',
  M: 'modified',
  R: 'renamed',
  T: 'modified'
}

const NUMSTAT_TOKEN = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/

/** Parses `git diff --raw --numstat -z`: raw records first, then numstat records. A rename's
 *  paths follow its record as two more tokens in both sections. */
function parseTreeChanges(output: string): TurnChangesFile[] {
  const tokens = output.split('\0')
  const files: TurnChangesFile[] = []
  const counts = new Map<string, { added: number; removed: number }>()
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token.startsWith(':')) {
      const status = token.split(' ').at(-1)?.charAt(0) ?? ''
      const mapped = RAW_STATUS[status]
      const first = tokens[index + 1]
      if (mapped === undefined || first === undefined) {
        continue
      }
      if (status === 'R' || status === 'C') {
        const second = tokens[index + 2]
        index += 2
        if (second !== undefined) {
          files.push(
            status === 'R'
              ? { path: second, status: mapped, oldPath: first }
              : { path: second, status: mapped }
          )
        }
      } else {
        index += 1
        files.push({ path: first, status: mapped })
      }
      continue
    }
    const numstat = NUMSTAT_TOKEN.exec(token)
    if (!numstat) {
      continue
    }
    let path = numstat[3] ?? ''
    if (path === '') {
      path = tokens[index + 2] ?? ''
      index += 2
    }
    if (numstat[1] !== '-' && numstat[2] !== '-') {
      counts.set(path, { added: Number(numstat[1]), removed: Number(numstat[2]) })
    }
  }
  return files.map((file) => {
    const count = counts.get(file.path)
    return count ? { ...file, ...count } : file
  })
}

/**
 * The files under `cwd` that differ between two tree ids, named relative to it, with line counts
 * and renames detected; binary files carry no counts. Throws when git fails, so a caller can tell "nothing changed" from "unknown".
 */
export async function listTreeChanges(
  cwd: string,
  from: string,
  to: string
): Promise<TurnChangesFile[]> {
  const { stdout } = await gitExecFileAsync(
    ['diff', '--raw', '--numstat', '-z', '-M', '--relative', from, to, '--'],
    { cwd, maxBuffer: DIFF_MAX_BUFFER }
  )
  return parseTreeChanges(stdout)
}
