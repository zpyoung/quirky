// The writes behind `quirky view`: each is admitted by operation id like any other command, so a
// retry after a lost reply answers from the first run's receipt instead of writing again.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type {
  AgentSessionMutationEnvelope,
  AgentSessionWireRefusal
} from '../../../shared/agent-session-wire'
import type {
  AgentSessionViewGetResult,
  AgentSessionViewReceipt,
  AgentSessionViewReport
} from '../../../shared/rpc-contract/agent-session-view-results'
import { isCardText } from '../../../shared/harness-bridge/report-templates/request-progress'
import { listViewErrors } from '../../../shared/view-spec/view-error-listing'
import {
  commandReceiptScope,
  type CommandReceiptResult
} from '../agent-session-journal/command-receipt-schema'
import type { ExistingCommandReceipt } from '../agent-session-journal/command-receipt-table'
import { CommandReceiptExistsError } from '../agent-session-journal/command-receipt-transaction'
import type { JournalRow } from '../agent-session-journal/journal-row-schema'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import {
  EvidenceCards,
  type ChatCards,
  type EvidenceCardsDeps
} from '../evidence-cards/evidence-cards'
import { AgentSessionViewError } from './agent-session-view-error'
import {
  runStructuredAgentSessionMutation,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import type { MutationPlan } from './structured-agent-session-mutation-plans'
import { structuredAgentSessionConversationFence } from './structured-agent-session-provider-child'
import {
  createReportAnswers,
  type SessionReportAnswers
} from './structured-agent-session-report-answers'
import {
  createReportViews,
  reportSummary,
  type SessionReportViews
} from './structured-agent-session-report-views'
import { isViewSuperseded } from './structured-agent-session-view-superseded'
import {
  createHostVisuals,
  isVisual,
  visualIdentity,
  visualStanding,
  type VisualJournal,
  type VisualOpenInput,
  type VisualPatchInput,
  type VisualRefusal,
  type VisualStanding,
  type VisualUpdateInput,
  type VisualViewInput,
  type VisualWriteOperation,
  type VisualWriteResult
} from './structured-agent-session-visuals'

type ViewMutation<TInput> = TInput & { envelope: AgentSessionMutationEnvelope }

export type StructuredAgentSessionViews = ReturnType<typeof createHostViews>
/** One chat's reports, and those Quirky keeps current. */
export type ChatReports = SessionReportViews & SessionReportAnswers & { cards: ChatCards }

/** Takes the context fresh per call, as the host's other mutations do. */
export function createHostViews(
  context: () => StructuredAgentSessionMutationContext,
  checkPlan: EvidenceCardsDeps['checkPlan']
) {
  const visuals = createHostVisuals(() => context().deps)
  const takesAnswers = () => context().deps.takesViewAnswers?.() !== false
  const journal = async (sessionId: string) => (await context().conversation(sessionId)).journal

  const writer = (sessionId: string): SessionReportViews => {
    const { store } = context().deps
    return createReportViews({
      fence: () => structuredAgentSessionConversationFence(store, sessionId),
      canWrite: () => !store.readOnly,
      journal: () => journal(sessionId)
    })
  }
  const cards = new EvidenceCards({
    writer,
    journal,
    checkPlan,
    showsReports: (sessionId) => {
      const { adapter, store } = context().deps
      return adapter.showsReports?.(sessionId, store.getRecord(sessionId)?.provider) ?? null
    },
    logger: () => context().deps.logger
  })

  async function publish(
    method: string,
    { envelope, ...fields }: ViewMutation<Record<string, unknown>>,
    write: (journal: VisualJournal, operation: VisualWriteOperation) => Promise<VisualWriteResult>
  ): Promise<AgentSessionViewReceipt> {
    const host = context()
    const { store } = host.deps
    if (store.readOnly) {
      throw new AgentSessionViewError(
        'session-refused',
        'This host cannot write to the chat right now.'
      )
    }
    // The chat, not the CLI process: a retry comes from a new one.
    const caller = { callerKey: `agent-session:${envelope.sessionId}` }
    const assertNew = (): void => {
      const held = store.readCommandReceipt(
        commandReceiptScope(caller.callerKey),
        envelope.clientOperationId
      )
      if (held.verdict !== 'absent') {
        throw receiptExists(held, envelope.payloadFingerprint)
      }
    }
    const plan: MutationPlan<VisualStanding> = {
      method,
      fields,
      conversationWrite: true,
      commandReceipt: { result: rowReceipt, unwritten: standingReceipt },
      run: async (ctx) => {
        const written = await write(ctx.journal, {
          assertNew,
          ...(ctx.operationReceipt ? { receipt: ctx.operationReceipt } : {})
        })
        if (!written.ok) {
          // never the view, the chat or its content: which command, and why it was refused
          host.deps.logger.warn('a change to a view was refused', {
            scope: 'view-publish',
            method,
            reason: written.reason
          })
          throw viewRefusalError(written, takesAnswers())
        }
        return { ok: true, value: written.view }
      },
      replay: (_ctx, _outcome, receipt) => receiptStanding(receipt)
    }
    await host.conversation(envelope.sessionId)
    // Outside the session's queue, which a start or an option write can hold while the agent waits
    // on this very command. The journal's write queue orders it.
    const result = await runStructuredAgentSessionMutation(host, caller, envelope, plan)
    if (!result.ok) {
      throw operationRefusalError(result.refusal)
    }
    return { ...viewReport(result.value, takesAnswers()), replayed: result.replayed }
  }

  return {
    open: (params: ViewMutation<VisualOpenInput>) =>
      publish('agentSession.view.open', params, (journal, operation) =>
        visuals.open(params.envelope.sessionId, journal, params, operation)
      ),
    update: (params: ViewMutation<VisualUpdateInput>) =>
      publish('agentSession.view.update', params, (journal, operation) => {
        refuseCard(journal, params.viewId)
        return visuals.update(params.envelope.sessionId, journal, params, operation)
      }),
    patch: (params: ViewMutation<VisualPatchInput>) =>
      publish('agentSession.view.patch', params, (journal, operation) => {
        refuseCard(journal, params.viewId)
        return visuals.patch(params.envelope.sessionId, journal, params, operation)
      }),
    close: (params: ViewMutation<VisualViewInput>) =>
      publish('agentSession.view.close', params, (journal, operation) =>
        visuals.close(params.envelope.sessionId, journal, params, operation)
      ),
    read: async (sessionId: string, viewId: string): Promise<AgentSessionViewGetResult> => {
      const host = context()
      const { journal } = await host.conversation(sessionId)
      const read = visuals.read(journal, { viewId })
      if (!read.ok) {
        throw viewRefusalError(read, takesAnswers())
      }
      const superseded = isViewSuperseded(journal, host.deps.store.getRecord(sessionId), viewId)
      return { ...viewReport(read.view, takesAnswers() && !superseded), spec: read.spec }
    },
    /** One chat's reports, for the host's own modules; no client can reach them. */
    reports: (sessionId: string): ChatReports => ({
      ...writer(sessionId),
      ...createReportAnswers({
        takesAnswers,
        record: () => context().deps.store.getRecord(sessionId),
        journal: () => journal(sessionId)
      }),
      cards: cards.of(sessionId)
    }),
    /** One journal commit, or a journal that was just opened. */
    observe: (sessionId: string, observed: AgentSessionJournal | undefined): void =>
      cards.observe(sessionId, observed)
  }
}

/** What Quirky put in the chat, an agent may close but not write in. */
function refuseCard(journal: VisualJournal, viewId: string): void {
  const refused = (source: string, nextStep: string) =>
    new AgentSessionViewError(
      'session-refused',
      `Quirky fills in view ${viewId} from ${source}. Nothing was changed.`,
      { nextSteps: [nextStep] }
    )
  if (isCardText(reportSummary(journal, viewId) ?? '')) {
    throw refused('its own records', 'Use the present tool again to bring the card up to date.')
  }
  const body = journal.itemBody(agentJournalItemKey(visualIdentity(viewId)))
  if (isVisual(body) && body.resourceView) {
    throw refused(
      'a view that waits for its owner',
      'Propose the changed view with the tool that proposed this one.'
    )
  }
}

function viewReport(
  { viewId, version, closed, status }: VisualStanding,
  takesAnswers: boolean
): AgentSessionViewReport {
  return {
    viewId,
    version,
    closed,
    interaction: status && { status, answerable: status === 'available' && takesAnswers }
  }
}

function standingReceipt({
  viewId,
  version,
  closed,
  status
}: VisualStanding): CommandReceiptResult {
  return { kind: 'view', viewId, version, closed, status }
}

function rowReceipt(row: JournalRow | undefined): CommandReceiptResult {
  if (row?.kind !== 'item' || row.body.kind !== 'visual') {
    throw new Error('an accepted view write requires its visual row')
  }
  return standingReceipt(visualStanding(row.body))
}

function receiptStanding(receipt: CommandReceiptResult | undefined): VisualStanding | null {
  if (receipt?.kind !== 'view') {
    return null
  }
  const { kind: _kind, ...standing } = receipt
  return standing
}

function receiptExists(
  existing: ExistingCommandReceipt,
  fingerprint: string
): CommandReceiptExistsError {
  return new CommandReceiptExistsError(
    existing.verdict === 'unreadable'
      ? { inserted: false, reason: 'unreadable', existing }
      : {
          inserted: false,
          reason: existing.receipt.fingerprint === fingerprint ? 'duplicate' : 'conflict',
          existing
        }
  )
}

function viewRefusalError(refusal: VisualRefusal, takesAnswers: boolean): AgentSessionViewError {
  switch (refusal.reason) {
    case 'invalid-spec': {
      const errors = listViewErrors(refusal.errors)
      return new AgentSessionViewError('invalid-spec', `Invalid view: ${errors.join('; ')}`, {
        errors
      })
    }
    case 'not-found':
      return new AgentSessionViewError('not-found', 'No view with that id in this chat.')
    default: {
      const { viewId, version } = refusal.view
      const { message, nextSteps } = standingRefusalWords(refusal.reason, viewId, version)
      return new AgentSessionViewError(refusal.reason, message, {
        ...viewReport(refusal.view, takesAnswers),
        ...(nextSteps ? { nextSteps } : {})
      })
    }
  }
}

function standingRefusalWords(
  reason: Extract<VisualRefusal, { view: VisualStanding }>['reason'],
  viewId: string,
  version: number
): { message: string; nextSteps?: string[] } {
  const refresh = `Run quirky view get --id ${viewId} --json, check that your change still applies, then retry it with --expected-version set to the version it prints.`
  switch (reason) {
    case 'closed':
      return { message: `View ${viewId} is closed; open a new one.` }
    case 'answered':
      return {
        message: `View ${viewId} was answered, so it no longer changes; open a new one for another decision.`
      }
    case 'not-interactive':
      return {
        message: `View ${viewId} was opened without an interaction and stays read-only; open a new one to ask for a decision.`
      }
    case 'version-required':
      return {
        message: `View ${viewId} asks for a decision, so name the version you are changing.`,
        nextSteps: [refresh]
      }
    case 'stale-version':
      return {
        message: `View ${viewId} is now at version ${version}. Nothing was changed.`,
        nextSteps: [refresh]
      }
    case 'spec-unavailable':
      return {
        message: `The stored content of view ${viewId} cannot be read on this host.`,
        nextSteps: ['Close the view, then open a new one with the full spec.']
      }
  }
}

function operationRefusalError(refusal: AgentSessionWireRefusal): AgentSessionViewError {
  switch (refusal.code) {
    case 'agent_session_operation_conflict':
      return new AgentSessionViewError(
        'operation-conflict',
        'That operation id was already used for a different change. Nothing was changed; leave the id out to run this as a new one.'
      )
    case 'agent_session_operation_unknown':
      return new AgentSessionViewError(
        'operation-unknown',
        'This host cannot tell how that operation ended, so it was not run again.'
      )
    default:
      return new AgentSessionViewError(
        'session-refused',
        refusal.message ?? 'This host refused the change.'
      )
  }
}
