// The reports a host module shows in a chat: an ordinary reply with the summary, and a view right
// below it. The caller chooses the view's id, so a report asked for twice is written once.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session-journal-types'
import type { ViewSpec } from '../../../shared/view-spec/view-spec-types'
import type { JournalStep } from '../agent-session-journal/journal-step-writer'
import {
  isVisual,
  runningTurnScope,
  visualBody,
  visualIdentity,
  type VisualJournal
} from './structured-agent-session-visuals'

/** Several writes as one turn in the journal's queue. */
type ReportJournal = Pick<VisualJournal, 'itemBody' | 'runningTurn'> & {
  appendSteps(steps: readonly JournalStep[]): Promise<unknown>
}

type ReportInput = {
  /** Chosen by the caller, so asking again names the same view. */
  viewId: string
  spec: ViewSpec
  /** Written as an ordinary reply right above the view. */
  summary: string
  /** Nothing is written once this is aborted, unless the write had already begun. */
  signal: AbortSignal
}

export type ReportOpenResult =
  | { ok: true; viewId: string; version: number }
  | { ok: false; reason: 'not-found' | 'unwritable' }

export type SessionReportViews = {
  open(input: ReportInput): Promise<ReportOpenResult>
  /** The view's revision, or null when the chat has no such view. */
  version(viewId: string): Promise<number | null>
}

export type SessionReportViewsDeps = {
  /** The fence a host-written row is stamped with. */
  fence: () => number
  /** False when this process may not write the journal. */
  canWrite: () => boolean
  /** The chat's journal, opened for each call. */
  journal: () => Promise<ReportJournal>
}

export function createReportViews(deps: SessionReportViewsDeps): SessionReportViews {
  return {
    open: async (input) => {
      const journal = await deps.journal()
      return deps.canWrite()
        ? openReport(journal, deps.fence(), input)
        : { ok: false, reason: 'unwritable' }
    },
    version: async (viewId) => {
      const journal = await deps.journal()
      // A write that is already in the queue decides the answer.
      await journal.appendSteps([])
      return versionOf(journal, viewId)
    }
  }
}

/** Opens a view and its summary once per `viewId`; a view that is already there is left alone. */
async function openReport(
  journal: ReportJournal,
  fence: number,
  { viewId, spec, summary, signal }: ReportInput
): Promise<ReportOpenResult> {
  const options = { fence, turnScope: runningTurnScope(journal) }
  let needed = false
  await journal.appendSteps([
    {
      kind: 'item',
      options,
      resolve: () => {
        needed = !signal.aborted && versionOf(journal, viewId) === null
        const written = journal.itemBody(agentJournalItemKey(summaryIdentity(viewId))) !== null
        const blocks = [{ type: 'text' as const, text: summary }]
        return needed && !written
          ? {
              identity: summaryIdentity(viewId),
              body: { kind: 'message', role: 'assistant', blocks }
            }
          : null
      }
    },
    {
      kind: 'item',
      options,
      resolve: () => {
        const { title } = spec
        const body = visualBody({ viewId, version: 1, placement: 'inline', spec, title })
        return needed ? { identity: visualIdentity(viewId), body } : null
      }
    }
  ])
  const version = versionOf(journal, viewId)
  return version === null ? { ok: false, reason: 'not-found' } : { ok: true, viewId, version }
}

function summaryIdentity(viewId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `visual-summary:${viewId}` }
}

function versionOf(journal: Pick<VisualJournal, 'itemBody'>, viewId: string): number | null {
  const body = journal.itemBody(agentJournalItemKey(visualIdentity(viewId)))
  return isVisual(body) ? body.version : null
}
