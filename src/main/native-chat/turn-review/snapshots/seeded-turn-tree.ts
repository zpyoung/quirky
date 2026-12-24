// Writes a turn's tree from a copy of the user's index, whose cached file times let git skip
// hashing everything that has not changed. The user's index is only ever read.

import { join } from 'node:path'
import {
  lastGitConfigValue,
  parseGitBool,
  readCaptureConfig
} from '../../checkpoints/git-checkpoint-capture-config'
import {
  buildCheckpointEnv,
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit
} from '../../checkpoints/git-checkpoint-env'
import { attributesChangedBetweenTrees } from '../../checkpoints/git-checkpoint-index-staleness'
import { listLfsFilterNames } from '../../checkpoints/git-checkpoint-lfs-filters'
import { resolveLocalGitIndexPath } from '../../checkpoints/git-checkpoint-repo-probe'
import { seedFromUserIndex } from '../../checkpoints/git-checkpoint-seed'

const INDEX_CONFIG = [...CHECKPOINT_INDEX_CONFIG, '-c', 'core.untrackedCache=false']

/** Settings under which an unchanged-looking file cannot be taken at the index's word. A sparse
 *  checkout is left to the full path too, which decides differently what lies outside it. */
function cachedStatsAreTrustworthy(config: string): boolean {
  const sparse = lastGitConfigValue(config, 'core.sparsecheckout')
  const ctime = lastGitConfigValue(config, 'core.trustctime')
  return (
    (sparse === undefined || !parseGitBool(sparse)) &&
    (ctime === undefined || parseGitBool(ctime)) &&
    lastGitConfigValue(config, 'core.checkstat')?.toLowerCase() !== 'minimal'
  )
}

/**
 * The tree a full re-hash of `cwd` over `head` would write, or null when the user's index cannot
 * be relied on to say what is unchanged. Never throws.
 *
 * One difference remains by design of the index: a committed file that its own attributes would
 * rewrite keeps its committed bytes here until it is touched.
 */
export async function writeSeededTurnTree(input: {
  cwd: string
  head: string
  /** `cwd` below the repository top level; empty at the top. */
  folder: string
  /** A directory of the caller's to build the index in. */
  scratch: string
}): Promise<string | null> {
  const target = { cwd: input.cwd }
  try {
    const config = (await readCaptureConfig(target)).stdout
    const indexPath = cachedStatsAreTrustworthy(config)
      ? await resolveLocalGitIndexPath(input.cwd)
      : null
    if (!indexPath) {
      return null
    }
    const tempIndexPath = join(input.scratch, 'seeded-index')
    const env = buildCheckpointEnv({ GIT_INDEX_FILE: tempIndexPath })
    const seeded = await seedFromUserIndex({
      target,
      indexPath,
      tempIndexPath,
      sparseCheckout: false,
      lfsFilters: listLfsFilterNames(config),
      env
    })
    if (!seeded) {
      return null
    }
    const only = input.folder === '' ? [] : ['--', '.']
    await runCheckpointGit(target, [...INDEX_CONFIG, 'add', '-A', ...only], { env })
    const tree = (
      await runCheckpointGit(target, [...INDEX_CONFIG, 'write-tree'], { env })
    ).stdout.trim()
    // attributes decide how a file is hashed, so changing them makes the cached hashes stale
    const stale = await attributesChangedBetweenTrees({
      target,
      previousTree: input.head,
      tree,
      env
    })
    return stale ? null : tree
  } catch {
    return null
  }
}
