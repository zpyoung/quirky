// Publishes a report an agent wrote as one summary and one view of its own chat.

import { createHash } from 'node:crypto'
import type { z } from 'zod'
import { PRESENT_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import {
  adaptReport,
  reportTemplate,
  type ReportTemplateId
} from '../../../shared/harness-bridge/present-report'
import type { RecordedChecks } from '../../../shared/harness-bridge/report-templates/recorded-checks'
import { withTimeout } from '../../../shared/promise-timeout-fallback'
import { isPlainObject } from '../../../shared/view-spec/view-spec-check-state'
import { defineHostModule, hostRequest, type HostModuleCall } from './host-module'

const { requests } = PRESENT_CONTRACT
// Judging a large repository takes a while, and the tool waits four seconds for its answer.
const CHECKS_LIMIT_MS = 2000
type PresentCall = z.infer<typeof requests.publish.params>
type Published = z.infer<typeof requests.publish.result>
type Receipt = Extract<Published, { status: 'shown' }>['receipt']

/** `report` without what Pi changes to fit the tool's schema: it runs a call with the changed report
 *  but saves the model's own, and both have to name the same view. */
function asWritten(report: unknown): unknown {
  if (Array.isArray(report)) {
    return report.length === 1 ? asWritten(report[0]) : report.map(asWritten)
  }
  if (isPlainObject(report)) {
    return Object.fromEntries(
      Object.entries(report)
        .map(([key, value]) => [key, asWritten(value)])
        .filter(([, value]) => value !== '')
    )
  }
  return report === null || report === 'null' ? '' : String(report)
}

/** The report is part of the name because some model providers use a tool call id again. */
function reportViewId(session: string, { callId, report }: PresentCall): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([session, callId, asWritten(report)]))
    .digest('hex')
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    digest.slice(12, 16),
    digest.slice(16, 20),
    digest.slice(20, 32)
  ].join('-')
}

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
  const viewId = reportViewId(call.scope.session, params)
  await call.toolStarted(params.callId)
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
  const viewId = reportViewId(call.scope.session, params)
  const version = await call.views.version(viewId)
  const template = reportTemplate(params.report)
  return { receipt: version === null ? null : receiptFor(call, viewId, version, template) }
}

export const present = defineHostModule(PRESENT_CONTRACT, {
  requests: {
    publish: hostRequest(requests.publish, publish),
    receipt: hostRequest(requests.receipt, receipt)
  },
  events: {}
})
