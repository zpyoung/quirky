import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import { switchItemAgentLabel } from '../../../shared/agent-session-switch-item'
import type { ResolvedPeer } from '../../../shared/consult/consult-saved-peer'
import {
  handoffTranscriptPath,
  writeHandoffTranscript
} from '../harness-switch/handoff-transcript-file'
import { buildOwnerConsultContext, leadMessageSource } from './consult-context-builder'
import type { ConsultHostPorts } from './consult-host-ports'
import type { Consult, PeerRun } from './consult-model'

/** What one peer is sent for this consult. An owner consult carries the chat or its catch-up. */
export async function peerBriefFor(
  ports: ConsultHostPorts,
  consult: Consult,
  run: PeerRun,
  peerSessionId: string,
  peer: { agent: ResolvedPeer['agent']; model: string }
): Promise<{ body: AgentJournalMessageItem; lastContextItemId?: string | null }> {
  const lead = ports.store.getRecord(consult.leadSessionId)
  const from = leadMessageSource(
    consult.leadSessionId,
    lead?.conversationName ?? (lead ? switchItemAgentLabel(lead.provider) : null)
  )
  const message = (text: string): AgentJournalMessageItem => ({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    ...(from ? { from } : {})
  })
  if (!consult.owner) {
    return { body: message(run.task ? await run.task.brief() : consult.brief) }
  }
  const journal = await ports.journal(consult.leadSessionId)
  const target = {
    stateDirectory: ports.stateDirectory(),
    sessionId: peerSessionId,
    switchItemId: `consult-${consult.consultId}`
  }
  const context = buildOwnerConsultContext({
    items: journal.snapshot().items,
    ownerText: consult.owner.text,
    peer,
    sinceItemId: ports.store.getRecord(peerSessionId)?.peerOf?.lastContextItemId ?? null,
    transcriptPath: handoffTranscriptPath(target)
  })
  if (context.fullTranscript !== null) {
    await writeHandoffTranscript({ ...target, text: context.fullTranscript }).catch(() => null)
  }
  return { body: message(context.text), lastContextItemId: context.lastContextItemId }
}
