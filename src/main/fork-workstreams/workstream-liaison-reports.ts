import { randomUUID } from 'node:crypto'
import type {
  WorkstreamDirectiveParams,
  WorkstreamReportParams
} from '../../shared/fork-workstreams/workstream-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { firstLine, type WorkstreamLiaisonSignals } from './workstream-liaison-lifecycle'
import type { WorkstreamRecordBook } from './workstream-record-book'

function requireText(value: string, what: 'report' | 'directive'): string {
  const text = value.trim()
  if (!text) {
    throw new PublicRpcError(
      'invalid_argument',
      'invalid_argument',
      [],
      undefined,
      `A ${what} needs text.`
    )
  }
  return text
}

/**
 * Records the orchestrator's progress report and stamps its time. A running liaison is woken with
 * the full text; without one the report lands in the activity feed so it is never lost. A
 * milestone report goes through `recordMilestone` instead.
 */
export async function recordOrchestratorReport(
  deps: {
    book: WorkstreamRecordBook
    signals: WorkstreamLiaisonSignals
    recordMilestone: (id: string, text: string) => Promise<void>
  },
  id: string,
  input: WorkstreamReportParams
): Promise<void> {
  const { book, signals } = deps
  const text = requireText(input.text, 'report')
  const listening = signals.liaisonIsRunning(id)
  signals.orchestratorReport(id, text, input.refs)
  await (input.milestone === true
    ? deps.recordMilestone(id, text)
    : book.mutate(id, (draft) => {
        draft.lastOrchestratorReportAt = book.now().toISOString()
        if (!listening) {
          book.pushActivity(draft, 'milestone', text, null)
        }
      }))
}

/** Logs the liaison's instruction and delivers it to the orchestrator as a high-priority wake. */
export async function deliverLiaisonDirective(
  deps: { book: WorkstreamRecordBook; signals: WorkstreamLiaisonSignals },
  id: string,
  input: WorkstreamDirectiveParams
): Promise<void> {
  const { book, signals } = deps
  const text = requireText(input.text, 'directive')
  const summary = `Liaison directive: ${firstLine(text)}`
  await book.mutate(id, (draft) => {
    book.pushActivity(draft, 'milestone', summary, null)
  })
  signals.send(
    id,
    {
      kind: 'liaison-directive',
      subject: randomUUID(),
      summary,
      by: 'liaison',
      envelope: signals.envelope('liaison-directive', text, input.refs)
    },
    'orchestrator'
  )
}
