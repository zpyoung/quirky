// How each task of a delegation stands, read from the chat's cards and the sessions' records so that a
// restart changes nothing about it.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  peerCardIdentity,
  type AgentJournalPeerCardItem
} from '../../../shared/consult/consult-journal-items'
import { delegatedPeerKey, delegatedTaskKind } from '../../../shared/delegation/delegated-task'
import { routingSummaryText } from '../../../shared/delegation/delegation-model-routing'
import type { Consult } from '../consult/consult-model'
import { workspaceTree } from './delegated-copies'
import { delegatedGrants } from './delegated-task-plan'
import type { DelegationHostPorts } from './delegated-task-run'
import type { DelegationLedger, LedgerRoot } from './delegation-ledger'
import { delegatedTaskName, delegationResultsText, type TaskReport } from './delegation-results'
import { proposalConflicts } from './proposal-conflicts'

type ReportedDelegation = {
  root: LedgerRoot
  leadSessionId: string
  /** Null for one that was over before this start of Quirky. */
  consult: Consult | null
}

export class DelegationReports {
  constructor(
    private readonly ports: DelegationHostPorts,
    private readonly ledger: DelegationLedger
  ) {}

  /** Everything the lead is owed. */
  async resultsText(delegation: ReportedDelegation): Promise<string> {
    const { root, leadSessionId, consult } = delegation
    const reports = await this.of(delegation)
    const grants = delegatedGrants(this.ports.engine, leadSessionId)
    const proposals = reports.flatMap(({ id, name }) => {
      const proposal = grants.get(id)?.proposal
      return proposal ? [{ title: name, proposal }] : []
    })
    return delegationResultsText(root.id, reports, {
      conflicts: await this.conflicts(leadSessionId, proposals),
      declined: consult?.status === 'declined'
    })
  }

  private async conflicts(
    leadSessionId: string,
    proposals: Parameters<typeof proposalConflicts>[1]
  ): Promise<string[]> {
    if (proposals.every(({ proposal }) => proposal.patch === null)) {
      return []
    }
    try {
      const workspace = await this.ports.workspaceFolder(leadSessionId)
      if (workspace === null) {
        throw new Error('the workspace is gone')
      }
      return await proposalConflicts(workspace, proposals, (await workspaceTree(workspace)).tree)
    } catch (error) {
      return [
        `Quirky couldn’t compare the proposals: ${error instanceof Error ? error.message : String(error)}. Compare them before you use them.`
      ]
    }
  }

  /** Read from the chat and the records, so a restart changes nothing about it. */
  async of({ root, leadSessionId, consult }: ReportedDelegation): Promise<TaskReport[]> {
    const { engine } = this.ports
    const grants = delegatedGrants(this.ports.engine, leadSessionId)
    const reports: TaskReport[] = []
    for (const child of this.ledger.view(root)?.children ?? []) {
      const peerKey = delegatedPeerKey(child.id)
      const item = await engine.writer.readItem(
        leadSessionId,
        agentJournalItemKey(peerCardIdentity(root.id, peerKey))
      )
      const card = item?.body.kind === 'peer-card' ? item.body : null
      const grant = grants.get(child.id)
      const kind = delegatedTaskKind(child.id) ?? 'investigate'
      const reviewed = grant?.reviews ? this.modelOf(leadSessionId, grant.reviews) : null
      reports.push({
        id: child.id,
        kind,
        name:
          card?.peer.name ?? consult?.runs.get(peerKey)?.peer.name ?? delegatedTaskName(kind, ''),
        ...cardFacts(card),
        ...(!card && child.endedAt === null ? { state: 'starting' } : {}),
        reviews: grant?.reviews ?? null,
        routing: grant?.routing ? routingSummaryText(grant.routing) : null,
        sameModel: card !== null && reviewed !== null && reviewed === card.peer.model,
        changed: grant?.proposal ?? null,
        unproven: child.sessionId !== null && child.endedAt !== null && child.proof === null
      })
    }
    return reports
  }

  private modelOf(leadSessionId: string, taskId: string): string | null {
    const record = this.ports.engine.ports.store
      .listRecords()
      .find(
        ({ peerOf }) =>
          peerOf?.leadSessionId === leadSessionId && peerOf.peerKey === delegatedPeerKey(taskId)
      )
    return record?.peerOf?.peer.model ?? null
  }
}

function cardFacts(
  card: AgentJournalPeerCardItem | null
): Pick<TaskReport, 'state' | 'activity' | 'reply' | 'failure' | 'model' | 'costUsd' | 'seconds'> {
  if (!card) {
    return {
      state: 'not-started',
      activity: null,
      reply: null,
      failure: null,
      model: null,
      costUsd: null,
      seconds: null
    }
  }
  const { state, activity, reply, failure, peer, usage, startedAt, finishedAt } = card
  return {
    state,
    activity,
    reply,
    failure: failure?.detail ?? null,
    model: peer.model || null,
    costUsd: usage?.costUsd ?? null,
    seconds: finishedAt === null ? null : Math.round((finishedAt - startedAt) / 1000)
  }
}
