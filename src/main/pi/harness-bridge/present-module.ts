// Publishes a report an agent wrote as one summary and one view of its own chat.

import type { z } from 'zod'
import { PRESENT_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import {
  adaptReport,
  isKeptCurrent,
  reportTemplate,
  type ReportTemplateId
} from '../../../shared/harness-bridge/present-report'
import type { RecordedChecks } from '../../../shared/harness-bridge/report-templates/recorded-checks'
import { withTimeout } from '../../../shared/promise-timeout-fallback'
import { reportAsWritten, reportViewId } from '../../native-chat/evidence-cards/report-view-id'
import { defineHostModule, hostRequest, type HostModuleCall } from './host-module'

const { requests } = PRESENT_CONTRACT
// Judging a large repository takes a while, and the tool waits four seconds for its answer.
const CHECKS_LIMIT_MS = 2000
type PresentCall = z.infer<typeof requests.publish.params>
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

async function publish(params: PresentCall, call: HostModuleCall): Promise<Published> {
  const adapted = adaptReport(params.report)
  if (!adapted.ok) {
    return { status: 'refused', errors: adapted.errors }
  }
  if (!call.views) {
    return { status: 'unavailable' }
  }
  const viewId = callViewId(call.scope.session, params)
  await call.toolStarted(params.callId)
  const card = isKeptCurrent(adapted.template)
    ? await call.views.cards.show(params, call.signal)
    : null
  if (card) {
    return card.ok
      ? {
          status: 'shown',
          receipt: receiptFor(call, card.viewId, card.version, adapted.template)
        }
      : { status: 'unavailable' }
  }
  // Read after the call's row, so a check that ran just before it is already recorded.
  const drawn = adapted.asksForChecks
    ? adaptReport(params.report, await recordedChecks(call))
    : adapted
  if (!drawn.ok) {
    return { status: 'refused', errors: drawn.errors }
  }
  const { spec, summary, template, decision } = drawn
  const opened = await call.views.open({ viewId, spec, summary, signal: call.signal })
  call.signal.throwIfAborted()
  return opened.ok
    ? {
        status: 'shown',
        receipt: receiptFor(call, viewId, opened.version, template),
        ...(decision ? { decision } : {})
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
  return { receipt: version === null ? null : receiptFor(call, viewId, version, template) }
}

export const present = defineHostModule(PRESENT_CONTRACT, {
  requests: {
    publish: hostRequest(requests.publish, publish),
    receipt: hostRequest(requests.receipt, receipt)
  },
  events: {}
})
