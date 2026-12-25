// Publishes a report an agent wrote as one summary and one view of its own chat.

import { createHash } from 'node:crypto'
import type { z } from 'zod'
import { PRESENT_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import { adaptReport, type ReportTemplateId } from '../../../shared/harness-bridge/present-report'
import { defineHostModule, hostRequest, type HostModuleCall } from './host-module'

const { requests } = PRESENT_CONTRACT
type PresentCall = z.infer<typeof requests.publish.params>
type Published = z.infer<typeof requests.publish.result>
type Receipt = Extract<Published, { status: 'shown' }>['receipt']

/** The report is part of the name because some model providers use a tool call id again. */
function reportViewId(session: string, { callId, report }: PresentCall): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([session, callId, report]))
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
  { session }: HostModuleCall,
  viewId: string,
  version: number,
  template: ReportTemplateId
): Receipt => ({ v: 1, session, viewId, version, template })

async function publish(params: PresentCall, call: HostModuleCall): Promise<Published> {
  const adapted = adaptReport(params.report)
  if (!adapted.ok) {
    return { status: 'refused', errors: adapted.errors }
  }
  if (!call.views) {
    return { status: 'unavailable' }
  }
  const { spec, summary, template } = adapted
  const viewId = reportViewId(call.session, params)
  await call.toolStarted(params.callId)
  const opened = await call.views.open({ viewId, spec, summary, signal: call.signal })
  call.signal.throwIfAborted()
  return opened.ok
    ? { status: 'shown', receipt: receiptFor(call, viewId, opened.version, template) }
    : { status: 'unavailable' }
}

async function receipt(
  params: PresentCall,
  call: HostModuleCall
): Promise<z.infer<typeof requests.receipt.result>> {
  const adapted = adaptReport(params.report)
  if (!adapted.ok || !call.views) {
    return { receipt: null }
  }
  const viewId = reportViewId(call.session, params)
  const version = await call.views.version(viewId)
  return { receipt: version === null ? null : receiptFor(call, viewId, version, adapted.template) }
}

export const present = defineHostModule(PRESENT_CONTRACT, {
  requests: {
    publish: hostRequest(requests.publish, publish),
    receipt: hostRequest(requests.receipt, receipt)
  },
  events: {}
})
