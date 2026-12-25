// The reports a host module shows in a chat: an ordinary reply with the summary, and a view right
// below it. The caller chooses the view's id, so a report asked for twice is written once, and one
// that is kept current is revised where it stands.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import type { ViewSpec } from '../../../shared/view-spec/view-spec-types'
import type { JournalStep } from '../agent-session-journal/journal-step-writer'
import {
  isVisual,
  revisionRefusal,
  runningTurnScope,
  visualBody,
  visualIdentity,
  type VisualJournal
} from './structured-agent-session-visuals'

/** Several writes as one turn in the journal's queue. */
type ReportJournal = Pick<VisualJournal, 'item' | 'itemBody' | 'runningTurn'> & {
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

type ReportRevision = Pick<ReportInput, 'viewId' | 'spec' | 'summary'> & {
  /** The revision the caller read before it worked this one out. */
  expectedVersion: number
}

type ReportReviseResult =
  /** The same version when the view already said exactly this. */
  | { ok: true; viewId: string; version: number }
  /** `asks`: the view is a question, so nothing but its own answer may change it. */
  | { ok: false; reason: 'not-found' | 'unwritable' | 'stale-version' | 'closed' | 'asks' }

export type SessionReportViews = {
  open(input: ReportInput): Promise<ReportOpenResult>
  /** Replaces what a view and its summary say, if nothing changed the view since. */
  revise(input: ReportRevision): Promise<ReportReviseResult>
  /** Replaces only the summary, for a view that takes no more changes. */
  summarize(input: Pick<ReportInput, 'viewId' | 'summary'>): Promise<void>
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
    revise: async (input) => {
      const journal = await deps.journal()
      return deps.canWrite()
        ? reviseReport(journal, deps.fence(), input)
        : { ok: false, reason: 'unwritable' }
    },
    summarize: async (input) => {
      const journal = await deps.journal()
      if (deps.canWrite()) {
        await journal.appendSteps([summaryStep(journal, deps.fence(), input, () => true)])
      }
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
        return needed && !written
          ? { identity: summaryIdentity(viewId), body: summaryBody(summary) }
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

/** Both in one turn of the queue, so no reader keeps a text that says something else than its view. */
async function reviseReport(
  journal: ReportJournal,
  fence: number,
  { viewId, spec, summary, expectedVersion }: ReportRevision
): Promise<ReportReviseResult> {
  const itemId = agentJournalItemKey(visualIdentity(viewId))
  let result: ReportReviseResult = { ok: false, reason: 'not-found' }
  await journal.appendSteps([
    {
      kind: 'item',
      options: { fence, turnScope: journal.item(itemId)?.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE },
      resolve: () => {
        const current = journal.itemBody(itemId)
        if (!isVisual(current)) {
          return null
        }
        if (current.interaction !== undefined) {
          result = { ok: false, reason: 'asks' }
          return null
        }
        const refused = revisionRefusal(current, { expectedVersion })
        if (refused) {
          const reason = refused.reason === 'stale-version' ? 'stale-version' : 'closed'
          result = { ok: false, reason }
          return null
        }
        const { placement, version } = current
        const body = visualBody({
          viewId,
          version: version + 1,
          placement,
          spec,
          title: spec.title
        })
        const same = body.spec.digest === current.spec.digest && body.title === current.title
        result = { ok: true, viewId, version: same ? version : body.version }
        return same ? null : { identity: visualIdentity(viewId), body }
      }
    },
    summaryStep(journal, fence, { viewId, summary }, () => result.ok)
  ])
  return result
}

function summaryStep(
  journal: ReportJournal,
  fence: number,
  { viewId, summary }: Pick<ReportInput, 'viewId' | 'summary'>,
  isWanted: () => boolean
): JournalStep {
  const identity = summaryIdentity(viewId)
  const itemId = agentJournalItemKey(identity)
  return {
    kind: 'item',
    options: { fence, turnScope: journal.item(itemId)?.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE },
    resolve: () => {
      const current = journal.itemBody(itemId)
      const body = summaryBody(summary)
      return isWanted() && current && JSON.stringify(current) !== JSON.stringify(body)
        ? { identity, body }
        : null
    }
  }
}

/** The text above a view, as the chat holds it now. */
export function reportSummary(
  journal: Pick<VisualJournal, 'itemBody'>,
  viewId: string
): string | null {
  const body = journal.itemBody(agentJournalItemKey(summaryIdentity(viewId)))
  const [text] = body?.kind === 'message' ? body.blocks : []
  return text?.type === 'text' ? text.text : null
}

function summaryBody(text: string): AgentJournalItemBody {
  return { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
}

const SUMMARY_PREFIX = 'visual-summary:'

export function summaryIdentity(viewId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `${SUMMARY_PREFIX}${viewId}` }
}

/** Whether a row is the text above a report. */
export const isReportSummary = (identity: AgentJournalItemIdentity): boolean =>
  identity.provider === 'quirky' && identity.clientMessageId.startsWith(SUMMARY_PREFIX)

function versionOf(journal: Pick<VisualJournal, 'itemBody'>, viewId: string): number | null {
  const body = journal.itemBody(agentJournalItemKey(visualIdentity(viewId)))
  return isVisual(body) ? body.version : null
}
