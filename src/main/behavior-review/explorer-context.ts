import type { BehaviorReview } from '../../shared/behavior-review/behavior-review'
import {
  SystemExplorerPlaceSchema,
  type SystemExplorerPlace
} from '../../shared/behavior-review/system-explorer'
import { MAX_NAMED_PATHS, type AskAnalyzer, type BehaviorComparison } from './behavior-comparison'

/** Keeps a comparison for the explorer. Null from an analyzer that can't, which costs only a link. */
export async function explorerPlaceOf(
  projectKey: string,
  { versions, paths }: Pick<BehaviorComparison, 'versions' | 'paths'>,
  { before, after }: Pick<BehaviorReview, 'before' | 'after'>,
  ask: AskAnalyzer
): Promise<SystemExplorerPlace | null> {
  const kept = await ask('open_context', {
    kind: 'range',
    subject: `${before.generation}..${after.generation}`,
    index: { generationId: after.generation },
    before: { generationId: before.generation },
    ...(versions.basis === 'folder-captures' ? { paths: paths.slice(0, MAX_NAMED_PATHS) } : {})
  }).catch(() => null)
  const { data = null } = SystemExplorerPlaceSchema.safeParse(
    kept && typeof kept === 'object' ? { ...kept, projectKey } : null
  )
  return data
}
