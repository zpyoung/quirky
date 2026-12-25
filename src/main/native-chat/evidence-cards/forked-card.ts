import type {
  AgentJournalItemBody,
  AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import { updatesRow } from '../../../shared/harness-bridge/report-templates/request-progress'
import { isPlainObject } from '../../../shared/view-spec/view-spec-check-state'
import { journalPayload } from '../agent-session-journal/journal-payload-bounds'
import { isReportSummary } from '../agent-session-wire/structured-agent-session-report-views'
import { storedContent } from '../agent-session-wire/structured-agent-session-visuals'

const KEPT = updatesRow({ ended: null })
const FORKED = updatesRow({ ended: 'forked' })

/** A row of a card as a fork keeps it: only the chat that showed the card keeps it current, so the
 *  copy says that it ended. */
export function cardSettledForFork(
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody
): AgentJournalItemBody {
  if (body.kind === 'visual') {
    const content = storedContent(body)
    const settled = JSON.stringify(content, (_key, value: unknown) =>
      isPlainObject(value) && value.key === KEPT.key && value.value === KEPT.value ? FORKED : value
    )
    return content === undefined || settled === JSON.stringify(content)
      ? body
      : { ...body, version: body.version + 1, spec: journalPayload(settled) }
  }
  if (body.kind !== 'message' || !isReportSummary(identity)) {
    return body
  }
  const blocks = body.blocks.map((block) =>
    block.type === 'text' && block.text.endsWith(KEPT.value)
      ? { ...block, text: `${block.text.slice(0, -KEPT.value.length)}${FORKED.value}` }
      : block
  )
  return { ...body, blocks }
}
