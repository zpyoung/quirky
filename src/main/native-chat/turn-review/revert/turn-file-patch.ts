import { gitStreamStdout } from '../../../git/runner'

export type TurnFilePatchRequest = {
  /** The folder the turn ran in; `path` is relative to it. */
  directory: string
  fromTree: string
  toTree: string
  path: string
  renamedFrom?: string
  maxBytes: number
}

/**
 * One file's patch between a turn's two trees. The diff tab and a revert both read it here, so the
 * hunk ids one names are the ids the other finds. Stops reading past `maxBytes`; throws when git does.
 */
export async function readTurnFilePatch({
  directory,
  fromTree,
  toTree,
  path,
  renamedFrom,
  maxBytes
}: TurnFilePatchRequest): Promise<{ patch: string; truncated: boolean }> {
  const chunks: string[] = []
  let bytes = 0
  let truncated = false
  await gitStreamStdout(
    [
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '-M',
      // a turn that ran in a subfolder names paths from there, whatever diff.relative says
      '--relative',
      fromTree,
      toTree,
      '--',
      ...(renamedFrom === undefined ? [] : [renamedFrom]),
      path
    ],
    {
      cwd: directory,
      env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' },
      onStdout: (chunk) => {
        bytes += Buffer.byteLength(chunk, 'utf8')
        chunks.push(chunk)
        if (bytes > maxBytes) {
          truncated = true
          return true
        }
        return false
      }
    }
  )
  return { patch: chunks.join(''), truncated }
}
