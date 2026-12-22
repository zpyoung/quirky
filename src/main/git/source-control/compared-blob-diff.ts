import type { GitDiffResult } from '../../../shared/git-diff-compare-types'
import type { GitRuntimeOptions } from '../git-runtime-options'
import { buildDiffResult } from './diff-result'
import { blobConversion, readComparedBlobAtOidPath, type GitBlobReadResult } from './git-blob-read'

/** Diffs one file between two commits; `oldPath` is its name on the left side of a rename. */
export async function diffComparedBlobs(
  worktreePath: string,
  args: {
    /** null when there is nothing to compare against, such as a root commit's parent. */
    leftOid: string | null
    rightOid: string
    filePath: string
    oldPath?: string
  },
  options: GitRuntimeOptions
): Promise<GitDiffResult> {
  const leftPath = args.oldPath ?? args.filePath
  const conversion = blobConversion(worktreePath, args.filePath, options)
  const leftConversion =
    leftPath === args.filePath ? conversion : blobConversion(worktreePath, leftPath, options)
  // Why concurrent: the two sides are independent `git show` spawns, so awaiting
  // them in series doubles the latency of every diff the review panel opens.
  const [leftBlob, rightBlob] = await Promise.all([
    args.leftOid !== null
      ? readComparedBlobAtOidPath(worktreePath, args.leftOid, leftPath, options, leftConversion)
      : Promise.resolve<GitBlobReadResult>({ content: '', isBinary: false, exists: false }),
    readComparedBlobAtOidPath(worktreePath, args.rightOid, args.filePath, options, conversion)
  ])

  return buildDiffResult(
    leftBlob.content,
    rightBlob.content,
    leftBlob.isBinary,
    rightBlob.isBinary,
    args.filePath,
    leftBlob.tooLarge === true || rightBlob.tooLarge === true,
    leftBlob.legacyEncoding ?? rightBlob.legacyEncoding
  )
}
