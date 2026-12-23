// What one of a turn's trees holds for a file, both as git stores it and as a checkout writes it.

import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../../git/runner'

export const REVERT_MAX_FILE_BYTES = 5 * 1024 * 1024

export type TreeVersion = {
  /** The stored bytes, which the turn's patch is written against. */
  stored: Buffer
  /** The bytes a checkout of this file writes, after line-ending conversion. */
  checkedOut: Buffer
  executable: boolean
}

const LS_TREE_ENTRY = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t/

/** Null when the path is not a regular file of a size a revert handles: a link, a submodule, a
 *  folder, too large or not there. */
export async function readTreeVersion(
  folder: string,
  tree: string,
  prefix: string,
  path: string
): Promise<TreeVersion | null> {
  const repositoryPath = `${prefix}${path}`
  const { stdout } = await gitExecFileAsync(
    ['ls-tree', '-z', '-l', '--full-tree', tree, '--', repositoryPath],
    { cwd: folder, env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' } }
  )
  const [, mode, type, oid, size] = LS_TREE_ENTRY.exec(stdout) ?? []
  if (type !== 'blob' || !oid || (mode !== '100644' && mode !== '100755')) {
    return null
  }
  if (Number(size) > REVERT_MAX_FILE_BYTES) {
    return null
  }
  const read = async (args: string[]): Promise<Buffer> =>
    (await gitExecFileAsyncBuffer(args, { cwd: folder, maxBuffer: REVERT_MAX_FILE_BYTES * 2 }))
      .stdout
  return {
    stored: await read(['cat-file', 'blob', oid]),
    checkedOut: await read(['cat-file', '--filters', `--path=${repositoryPath}`, oid]),
    executable: mode === '100755'
  }
}

/** Whether git rewrites the file's content on the way in or out (LFS and the like), so that its
 *  stored form cannot be merged with what is on disk. */
export async function hasContentFilter(folder: string, path: string): Promise<boolean> {
  const { stdout } = await gitExecFileAsync(
    ['check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', '--', path],
    { cwd: folder }
  )
  const fields = stdout.split('\0')
  return fields.some(
    (value, index) => index % 3 === 2 && value !== 'unspecified' && value !== 'unset'
  )
}
