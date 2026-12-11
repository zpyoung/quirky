import { RuntimeClientError } from '../runtime-client'

/** `--archive` / `--unarchive` as `worktree.set`'s `isArchived`; absent leaves it unchanged. */
export function getOptionalWorktreeArchiveFlag(
  flags: Map<string, string | boolean>
): boolean | undefined {
  const archive = flags.get('archive')
  const unarchive = flags.get('unarchive')
  if (archive === true && unarchive === true) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Choose either --archive or --unarchive, not both.'
    )
  }
  if (archive === true) {
    return true
  }
  return unarchive === true ? false : undefined
}
