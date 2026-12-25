// Publishes a report an agent wrote as one summary and one view of its own chat.

import { z } from 'zod'
import { PRESENT_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import {
  adaptReport,
  isKeptCurrent,
  reportTemplate,
  type ReportTemplateId
} from '../../../shared/harness-bridge/present-report'
import type { RecordedChecks } from '../../../shared/harness-bridge/report-templates/recorded-checks'
import { withTimeout } from '../../../shared/promise-timeout-fallback'
import type { EarlierReport } from '../../native-chat/evidence-cards/evidence-cards'
import type { ChatReports } from '../../native-chat/agent-session-wire/structured-agent-session-view-publishing'
import { reportAsWritten, reportViewId } from '../../native-chat/evidence-cards/report-view-id'
import {
  answersIn,
  followUpText,
  proposalSchema,
  reportDigest,
  type AnsweredProposal,
  type Proposal
} from './decision-follow-up'
import { defineHostModule, hostRequest, type HostModuleCall } from './host-module'

const { requests } = PRESENT_CONTRACT
// Judging a large repository takes a while, and the tool waits four seconds for its answer.
const CHECKS_LIMIT_MS = 2000
const PROPOSAL = 'asked'
const TOLD = 'told'
/** What the agent was given beside one message, which nothing after it may change. */
const toldSchema = z.object({ message: z.string(), text: z.string().nullable() })
type PresentCall = z.infer<typeof requests.receipt.params>
type AnswerCall = z.infer<typeof requests.answer.params>
type PublishCall = z.infer<typeof requests.publish.params>
type Published = z.infer<typeof requests.publish.result>
type Receipt = Extract<Published, { status: 'shown' }>['receipt']

/** The report is part of the name because some model providers use a tool call id again. */
const callViewId = (session: string, { callId, report }: PresentCall): string =>
  reportViewId([session, callId, reportAsWritten(report)])

const receiptFor = (
  { scope: { session } }: HostModuleCall,
  viewId: string,
  version: number,
  template: ReportTemplateId
): Receipt => ({ v: 1, session, viewId, version, template })

const recordedChecks = async ({ checks }: HostModuleCall): Promise<RecordedChecks> =>
  checks ? withTimeout<RecordedChecks>(checks.current(), CHECKS_LIMIT_MS, 'unreadable') : null

const workspaceFiles = async ({ checks }: HostModuleCall): Promise<string | null> =>
  checks ? withTimeout<string | null>(checks.files(), CHECKS_LIMIT_MS, null) : null

const proposals = (call: HostModuleCall): Proposal[] => call.reported(PROPOSAL, proposalSchema)

/** Stores what is about to be asked. False when it wasn't stored, so it must not be asked. */
function remembered(call: HostModuleCall, proposal: Proposal): boolean {
  call.remember(PROPOSAL, proposal.viewId, proposal)
  return proposals(call).some(({ viewId }) => viewId === proposal.viewId)
}

type Drawable = Extract<ReturnType<typeof adaptReport>, { ok: true }>

/** Shows a card as the person wants them now: none, any that was asked for, or one for a request. */
async function publish(params: PublishCall, call: HostModuleCall): Promise<Published> {
  const { views } = call
  if (views && call.cards === 'text') {
    // A call whose answer got lost before the person switched still has its card.
    const { receipt: shown, asks } = await receipt(params, call)
    return shown
      ? { status: 'shown', receipt: shown, ...(asks ? { asks } : {}) }
      : { status: 'unavailable' }
  }
  const adapted = adaptReport(params.report)
  if (!adapted.ok) {
    return { status: 'refused', errors: adapted.errors }
  }
  if (!views) {
    return { status: 'unavailable' }
  }
  await call.toolStarted(params.callId)
  return call.cards === 'automatic'
    ? views.cards.beside(params, (earlier) => showOnce(params, adapted, call, views, earlier))
    : show(params, adapted, call, views)
}

/** Shows the request's first report. A later one of the same title takes its place, and no other
 *  is shown: a chat that shows cards by itself must not fill up with them. */
async function showOnce(
  params: PublishCall,
  adapted: Drawable,
  call: HostModuleCall,
  views: ChatReports,
  earlier: readonly EarlierReport[]
): Promise<Published> {
  const newest = earlier.at(-1)
  const ownView = callViewId(call.scope.session, params)
  if (!newest || earlier.some(({ viewId, isOwnCard }) => isOwnCard || viewId === ownView)) {
    return show(params, adapted, call, views)
  }
  const recorded = adapted.asksForChecks ? await recordedChecks(call) : null
  const drawn = adaptReport(params.report, recorded)
  if (!drawn.ok) {
    return { status: 'refused', errors: drawn.errors }
  }
  const { spec, summary, template, decision } = drawn
  const sameTitle = earlier.findLast(({ title }) => title === spec.title)
  if (sameTitle && !sameTitle.isKeptCurrent && !isKeptCurrent(template)) {
    const { viewId, version: expectedVersion } = sameTitle
    call.signal.throwIfAborted()
    const revised = await views.revise({ viewId, spec, summary, expectedVersion })
    if (revised.ok) {
      return {
        status: 'shown',
        receipt: receiptFor(call, viewId, revised.version, template),
        ...(decision ? { decision } : {})
      }
    }
  }
  return { status: 'unavailable', already: (sameTitle ?? newest).title }
}

async function show(
  params: PublishCall,
  adapted: Drawable,
  call: HostModuleCall,
  views: ChatReports
): Promise<Published> {
  const viewId = callViewId(call.scope.session, params)
  const card = isKeptCurrent(adapted.template) ? await views.cards.show(params, call.signal) : null
  if (card) {
    return card.ok
      ? {
          status: 'shown',
          receipt: receiptFor(call, card.viewId, card.version, adapted.template)
        }
      : { status: 'unavailable' }
  }
  // Read after the call's row, so a check that ran just before it is already recorded.
  const wantsAnswer = params.ask === true && adapted.decision !== null && views.takesAnswers()
  const [recorded, files] = await Promise.all([
    adapted.asksForChecks ? recordedChecks(call) : null,
    wantsAnswer ? workspaceFiles(call) : null
  ])
  const asking = wantsAnswer ? adaptReport(params.report, recorded, null, true) : null
  const drawn =
    asking?.ok &&
    asking.asks &&
    asking.decision &&
    remembered(call, {
      viewId,
      template: asking.template,
      title: asking.spec.title,
      decision: asking.decision,
      report: reportDigest(asking.spec),
      files
    })
      ? asking
      : adaptReport(params.report, recorded)
  if (!drawn.ok) {
    return { status: 'refused', errors: drawn.errors }
  }
  const { spec, summary, template, decision } = drawn
  const opened = await views.open({ viewId, spec, summary, signal: call.signal })
  call.signal.throwIfAborted()
  // Read from the chat: a call that is asked again may find its question open or answered.
  const asks = opened.ok && (await views.asks(viewId))
  return opened.ok
    ? {
        status: 'shown',
        receipt: receiptFor(call, viewId, opened.version, template),
        ...(decision ? { decision } : {}),
        ...(asks ? { asks } : {})
      }
    : { status: 'unavailable' }
}

async function receipt(
  params: PresentCall,
  call: HostModuleCall
): Promise<z.infer<typeof requests.receipt.result>> {
  if (!call.views) {
    return { receipt: null }
  }
  const template = reportTemplate(params.report)
  const card = isKeptCurrent(template) ? await call.views.cards.find(params) : null
  if (card) {
    return { receipt: receiptFor(call, card.viewId, card.version, template) }
  }
  const viewId = callViewId(call.scope.session, params)
  const version = await call.views.version(viewId)
  return version === null
    ? { receipt: null }
    : {
        receipt: receiptFor(call, viewId, version, template),
        ...((await call.views.asks(viewId)) ? { asks: true } : {})
      }
}

/** What Quirky holds about the answers in `text`, or null when it carries none. */
async function followUpOf(
  { text, workedSince }: AnswerCall,
  views: ChatReports,
  call: HostModuleCall
): Promise<string | null> {
  const asked = proposals(call).toReversed()
  const answered: AnsweredProposal[] = []
  for (const [index, proposal] of asked.entries()) {
    const found = await views.answer(proposal.viewId)
    if (found) {
      const newerReport = asked
        .slice(0, index)
        .some(({ template, title }) => template === proposal.template && title === proposal.title)
      answered.push({ proposal, answer: found, newerReport, tooLate: workedSince })
    }
  }
  const carried = answersIn(text, answered)
  if (carried.length === 0) {
    return null
  }
  const files = workedSince ? null : await workspaceFiles(call)
  return carried.map((each) => followUpText(each, files)).join('\n\n')
}

async function answer(
  params: AnswerCall,
  call: HostModuleCall
): Promise<z.infer<typeof requests.answer.result>> {
  const message = reportViewId([params.at, params.text])
  const told = call.reported(TOLD, toldSchema).findLast((each) => each.message === message)
  // The first check stands: the agent's own work has changed the files since.
  if (params.workedSince && told) {
    return { text: told.text }
  }
  if (!call.views || proposals(call).length === 0) {
    return { text: null }
  }
  const text = await followUpOf(params, call.views, call)
  call.remember(TOLD, reportViewId([message, text]), { message, text })
  return { text }
}

export const present = defineHostModule(PRESENT_CONTRACT, {
  requests: {
    publish: hostRequest(requests.publish, publish),
    receipt: hostRequest(requests.receipt, receipt),
    answer: hostRequest(requests.answer, answer)
  },
  events: {}
})
