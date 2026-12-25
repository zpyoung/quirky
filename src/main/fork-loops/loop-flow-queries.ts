import type { TreeSnapshot } from '../../shared/fork-loops/loop-types'
import type { AnalyzerPluginHost } from '../behavior-review/analyzed-workspace'
import { limitation, readCitedAnswer } from '../flow-queries/cited-answer'
import { codePathSection, SUMMARY_BYTES } from '../flow-queries/code-path-section'
import type { StoredLoop } from './loop-database'
import type { LoopWorkspaceTarget } from './loop-notes-file'

const READER = { kind: 'desktop', subject: 'loops' } as const
const KEPT_BASELINES = 200

export type LoopFlowQueries = (args: {
  loop: Pick<StoredLoop, 'id' | 'worktreeId'>
  workspace: Pick<LoopWorkspaceTarget, 'kind'> | null
  before: Pick<TreeSnapshot, 'headSha'> | null
  signal: AbortSignal
}) => Promise<string>

/**
 * Tells the worker of a loop what its earlier iterations changed, as cited evidence for the prompt.
 * Nothing about the loop is decided from it, and its evaluator never sees it.
 */
export function createLoopFlowQueries(plugins: () => AnalyzerPluginHost | null): LoopFlowQueries {
  const baselines = new Map<string, string>()

  function baselineOf(loopId: string, headSha: string): string {
    const known = baselines.get(loopId)
    if (known !== undefined) {
      return known
    }
    baselines.set(loopId, headSha)
    const [oldest] = baselines.keys()
    if (baselines.size > KEPT_BASELINES && oldest !== undefined) {
      baselines.delete(oldest)
    }
    return headSha
  }

  return async ({ loop, workspace, before, signal }) => {
    const commit = before?.headSha ? baselineOf(loop.id, before.headSha) : null
    const folder = workspace?.kind === 'folder'
    const title = commit
      ? `What the source says changed since commit ${commit} (read-only evidence, not a check):`
      : 'What the source says changed (read-only evidence, not a check):'
    if (!commit && !folder) {
      return codePathSection(title, [limitation('no_baseline')])
    }
    const answer = await readCitedAnswer(
      {
        workspace: { workspaceId: loop.worktreeId },
        question: { ask: 'compare_behavior', baseline: commit ? { commit } : 'saved-index' },
        maxBytes: SUMMARY_BYTES,
        signal
      },
      plugins(),
      READER
    )
    return codePathSection(title, [answer])
  }
}
