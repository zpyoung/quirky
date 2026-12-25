// A client that draws views but not their controls would show dead buttons and never the decision's
// text, so it is sent an interactive view as a read-only summary. The journal keeps the view whole.

import { AGENT_SESSION_VIEW_CONTROLS_CLIENT_CAPABILITY } from '../../../../shared/agent-session-view-reply-capabilities'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { readOnlyViewSummary } from '../../../../shared/view-spec/read-only-view-summary'
import { readStoredViewInteraction } from '../../../../shared/view-spec/view-interaction-record'
import { journalPayload } from '../../../native-chat/agent-session-journal/journal-payload-bounds'
import type { RpcContext } from '../core'

type ViewReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

/** Whether some item this client is sent may need the summary; an in-process caller is this build. */
export function needsViewSummaries(ctx: ViewReader): boolean {
  return (
    ctx.clientKind !== undefined &&
    ctx.clientCapabilities?.includes(AGENT_SESSION_VIEW_CONTROLS_CLIENT_CAPABILITY) !== true
  )
}

/** `item` for a client `needsViewSummaries` names; itself when it is not an interactive view. */
export function summarizedViewItem(item: AgentJournalRenderItem): AgentJournalRenderItem {
  // a shortened item holds a cut spec, and its reader asks for the whole item before drawing it
  if (item.body.kind !== 'visual' || item.shortened) {
    return item
  }
  const { body } = item
  const interaction = readStoredViewInteraction(body.interaction)
  if (!interaction) {
    return item
  }
  const summary = readOnlyViewSummary({
    content: parsedSpec(body.spec.head),
    interaction,
    ...(body.title ? { title: body.title } : {}),
    ...(body.closed ? { closed: true } : {})
  })
  return { ...item, body: { ...body, spec: journalPayload(JSON.stringify(summary)) } }
}

function parsedSpec(head: string): unknown {
  try {
    return JSON.parse(head)
  } catch {
    return undefined
  }
}
