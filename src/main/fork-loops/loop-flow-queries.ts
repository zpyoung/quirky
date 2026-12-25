import type { AnalyzerPluginHost } from '../behavior-review/analyzed-workspace'
import { limitation, readCitedAnswer } from '../flow-queries/cited-answer'
import { codePathSection, SUMMARY_BYTES } from '../flow-queries/code-path-section'
import type { StoredLoop } from './loop-database'

const READER = { kind: 'desktop', subject: 'loops' } as const

export type LoopFlowQueries = (args: {
  loop: Pick<StoredLoop, 'worktreeId' | 'workspaceKind'>
  /** The commit the loop started from. A folder has none. */
  baseline: string | null
  signal: AbortSignal
}) => Promise<string>

/**
 * Tells the worker of a loop what its earlier iterations changed, as cited evidence for the prompt.
 * Nothing about the loop is decided from it.
 */
export function createLoopFlowQueries(plugins: () => AnalyzerPluginHost | null): LoopFlowQueries {
  return async ({ loop: { worktreeId, workspaceKind }, baseline: commit, signal }) => {
    const title = `What the source says changed${commit ? ` since commit ${commit}` : ''} (read-only evidence, not a check):`
    if (!commit && workspaceKind === 'git') {
      return codePathSection(title, [limitation('no_baseline')])
    }
    const answer = await readCitedAnswer(
      {
        workspace: { workspaceId: worktreeId },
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
