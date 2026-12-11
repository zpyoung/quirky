import type { GitDiffResult } from '../../../shared/git-diff-compare-types'
import { stableInFlightKey } from '../../../shared/in-flight-promise-dedupe'
import type { GitRuntimeOptions } from '../git-runtime-options'
import { gitRuntimeOptionsKey } from './git-runtime-options-cache-key'
import { gitDiffReadDedupe } from './git-read-cache-invalidation'
import { buildDiffResult } from './diff-result'
import { blobConversion, readComparedBlobAtOidPath } from './git-blob-read'

export async function getBranchDiff(
  worktreePath: string,
  args: {
    headOid: string
    mergeBase: string
    filePath: string
    oldPath?: string
  },
  options: GitRuntimeOptions = {}
): Promise<GitDiffResult> {
  return gitDiffReadDedupe.run(
    stableInFlightKey([
      'branchDiff',
      worktreePath,
      args.headOid,
      args.mergeBase,
      args.filePath,
      args.oldPath ?? null,
      ...gitRuntimeOptionsKey(options)
    ]),
    () => loadBranchDiff(worktreePath, args, options)
  )
}

async function loadBranchDiff(
  worktreePath: string,
  args: {
    headOid: string
    mergeBase: string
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
    readComparedBlobAtOidPath(worktreePath, args.mergeBase, leftPath, options, leftConversion),
    readComparedBlobAtOidPath(worktreePath, args.headOid, args.filePath, options, conversion)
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
