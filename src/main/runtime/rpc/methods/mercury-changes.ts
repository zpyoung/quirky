// Your history of Mercury proposals and plans, with retry and restore. Reads are yours or a local
// script's; a retry or restore is yours alone and only opens a new proposal, which still waits for
// your approval of its exact change.

import {
  MercuryChangesListParams,
  MercuryChangesProposalParams,
  type MercuryChangeEntry,
  type MercuryChangeItem,
  type MercuryChangesActionResult,
  type MercuryChangesListResult
} from '../../../../shared/mercury-changes'
import type {
  MercuryPlanRecord,
  MercuryProposalRecord,
  MercuryProposalStore
} from '../../../mercury-tools/mercury-proposal-store'
import {
  MercuryToolRefusal,
  type MercuryToolCaller
} from '../../../mercury-tools/mercury-tool-contract'
import {
  mercuryProposalServices,
  mercuryProposalStore,
  mercuryProposalsAvailable
} from '../../../mercury-tools/mercury-tool-host'
import { getProfileUserDataPath } from '../../../quirky-profiles/profile-storage-paths'
import { defineMethod } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { assertBotOwner, assertBotReader } from './bot-rpc-access'

const RETRYABLE = new Set(['rejected', 'expired', 'stale', 'refused', 'failed', 'skipped'])

function unavailable(): PublicRpcError {
  return new PublicRpcError(
    'unavailable',
    'mercury_changes_unavailable',
    [],
    undefined,
    'Mercury proposals are kept only on the host that runs Avatar and Bots.'
  )
}

function requireStore(): MercuryProposalStore {
  if (!mercuryProposalsAvailable()) {
    throw unavailable()
  }
  return mercuryProposalStore(getProfileUserDataPath())
}

function item(store: MercuryProposalStore, proposal: MercuryProposalRecord, key: string | null) {
  const marker = proposal.display.indexOf('Exact change:')
  const reason = proposal.outcome?.reason
  const result: MercuryChangeItem = {
    proposalId: proposal.id,
    key,
    summary: proposal.summary,
    status: proposal.status,
    resource: proposal.target,
    change: marker === -1 ? [] : proposal.display.slice(marker + 1),
    reason: typeof reason === 'string' ? reason : null,
    decidedAt: proposal.decidedAt,
    retryOf: proposal.retryOf,
    restoreOf: proposal.restoreOf,
    canRetry: RETRYABLE.has(proposal.status),
    canRestore: proposal.status === 'applied' && store.version(proposal.id) !== null
  }
  return result
}

function planEntry(store: MercuryProposalStore, plan: MercuryPlanRecord): MercuryChangeEntry {
  return {
    id: plan.id,
    kind: 'plan',
    title: plan.title,
    status: plan.status,
    createdAt: plan.createdAt,
    proposer: { role: plan.actor.role, botId: plan.actor.botId },
    items: plan.items.flatMap((entry) => {
      const proposal = entry.proposalId === null ? null : store.get(entry.proposalId)
      return proposal === null ? [] : [item(store, proposal, entry.key)]
    }),
    kept: plan.items.flatMap((entry) => (entry.kept === null ? [] : [entry.kept]))
  }
}

function listChanges(store: MercuryProposalStore, limit: number): MercuryChangesListResult {
  const plans = store.recentPlans(limit).map((plan) => planEntry(store, plan))
  const singles = store
    .recent(limit * 4)
    .filter((proposal) => store.planOf(proposal.id) === null)
    .slice(0, limit)
    .map((proposal): MercuryChangeEntry => ({
      id: proposal.id,
      kind: 'proposal',
      title: proposal.summary,
      status: proposal.status,
      createdAt: proposal.createdAt,
      proposer: { role: proposal.actor.role, botId: proposal.actor.botId },
      items: [item(store, proposal, null)],
      kept: []
    }))
  const entries = [...plans, ...singles]
    .sort((left, right) => right.createdAt - left.createdAt)
    .slice(0, limit)
  return { entries }
}

/** The proposer, as the proposal records it, asking again on the chat that first asked. */
function proposerOf(proposal: MercuryProposalRecord): MercuryToolCaller {
  const { actor } = proposal
  return {
    role: actor.role,
    slot:
      actor.role === 'bot' && actor.botId !== null
        ? { quirkyProfileId: '', role: 'bot', botId: actor.botId }
        : { quirkyProfileId: '', role: 'avatar' },
    profileKey: actor.profileKey,
    sessionId: proposal.sessionId,
    mercurySessionId: 'owner',
    turnId: 'owner',
    origin: 'interactive',
    scope: 'propose'
  }
}

async function act(
  proposalId: string,
  run: (
    services: NonNullable<Awaited<ReturnType<typeof mercuryProposalServices>>>,
    caller: MercuryToolCaller
  ) => Promise<{ proposalId: string }>
): Promise<MercuryChangesActionResult> {
  const proposal = requireStore().get(proposalId)
  if (proposal === null) {
    throw new PublicRpcError(
      'not_found',
      'mercury_proposal_not_found',
      [],
      undefined,
      'No such proposal.'
    )
  }
  const services = await mercuryProposalServices(getProfileUserDataPath())
  if (services === null) {
    throw unavailable()
  }
  try {
    const opened = await run(services, proposerOf(proposal))
    return { proposalId: opened.proposalId }
  } catch (error) {
    if (error instanceof MercuryToolRefusal) {
      throw new PublicRpcError(
        'invalid_argument',
        'mercury_proposal_refused',
        [],
        undefined,
        error.message
      )
    }
    throw error
  }
}

export const MERCURY_CHANGE_METHODS = [
  defineMethod({
    name: 'mercuryChanges.list',
    permission: 'workspace',
    params: MercuryChangesListParams,
    handler: (params, context): MercuryChangesListResult => {
      assertBotReader(context)
      return listChanges(requireStore(), params.limit ?? 30)
    }
  }),
  defineMethod({
    name: 'mercuryChanges.retry',
    permission: 'workspace',
    params: MercuryChangesProposalParams,
    handler: (params, context): Promise<MercuryChangesActionResult> => {
      assertBotOwner(context)
      return act(params.proposalId, (services, caller) =>
        services.proposals.retry(caller, params.proposalId)
      )
    }
  }),
  defineMethod({
    name: 'mercuryChanges.restore',
    permission: 'workspace',
    params: MercuryChangesProposalParams,
    handler: (params, context): Promise<MercuryChangesActionResult> => {
      assertBotOwner(context)
      return act(params.proposalId, (services, caller) =>
        services.proposals.restore(caller, params.proposalId)
      )
    }
  })
]
