import { listCapabilities } from './capability-list'
import { openSource, readSource } from './cited-source'
import { readChanges } from './compared-changes'
import { cancelRequest, checkIndex, listIndexes, refreshIndex } from './explorer-indexes'
import type { ExplorerCommand } from './explorer-scope'
import { addCheckNote, readFailurePage, suggestChecks } from './failure-checks'
import { listRuns, readObservedPath, readSpanEvidence } from './observed-path'
import { listHandlers, listSteps } from './path-steps'
import { changeMapping, readDrift, readGaps, readRequirements } from './requirement-links'
import { readContext } from './review-context'

/** What the panel can ask, by the command that the manifest gives it. */
export const explorerCommands: Record<string, ExplorerCommand> = {
  'explorer.indexes': listIndexes,
  'explorer.check': checkIndex,
  'explorer.refresh': refreshIndex,
  'explorer.cancel': cancelRequest,
  'explorer.capabilities': listCapabilities,
  'explorer.handlers': listHandlers,
  'explorer.steps': listSteps,
  'explorer.runs': listRuns,
  'explorer.observed': readObservedPath,
  'explorer.evidence': readSpanEvidence,
  'explorer.failure': readFailurePage,
  'explorer.checks': suggestChecks,
  'explorer.note': addCheckNote,
  'explorer.source': readSource,
  'explorer.open': openSource,
  'explorer.context': readContext,
  'explorer.changes': readChanges,
  'explorer.requirements': readRequirements,
  'explorer.gaps': readGaps,
  'explorer.drift': readDrift,
  'explorer.mapping': changeMapping
}
