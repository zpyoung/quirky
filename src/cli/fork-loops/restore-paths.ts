import type { LoopRestorePreview } from '../../shared/fork-loops/loop-checkpoint'
import { RuntimeClientError } from '../runtime/types'

/** What `--owned` stands for in a preview. */
export function pathsOnlyTheLoopChanged({ files }: Pick<LoopRestorePreview, 'files'>): string[] {
  const paths = files.filter(({ state }) => state === 'ready').map(({ path }) => path)
  if (paths.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      'The loop alone changed none of the files that differ; name them with --path'
    )
  }
  return paths
}
