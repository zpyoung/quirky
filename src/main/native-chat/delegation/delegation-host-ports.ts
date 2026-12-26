// What delegations read of the chat host that owns the lead and its tasks.

import { agentSessionSpend } from '../../../shared/agent-session-spend'
import {
  DELEGATION_ROUTING_ROLES,
  normalizeDelegationRoutingPreferences,
  type DelegationModelCandidate,
  type DelegationModelRef
} from '../../../shared/delegation/delegation-model-routing'
import { isStructuredAgentId } from '../../../shared/agent-session-provider-handle-encoding'
import { MERCURY_PRICE_BOOK, mercuryModelPrice } from '../../mercury/mercury-spend-prices'
import { observeStructuredSession } from '../../runtime/structured-worker-authority'
import { resolveStructuredSessionRecovery } from '../agent-session-wire/structured-agent-session-recovery-resolution'
import type { StructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-host'
import type { ConsultEngine } from '../consult/consult-runs'
import { hostTurnWorkspace } from '../turn-review/snapshots/host-turn-workspace'
import type { DelegationHostPorts } from './delegated-task-run'
import type { TaskCost } from './delegation-ledger'

const exited = (sessionId: string): boolean =>
  observeStructuredSession(sessionId).status === 'exited'

function costOf({
  micros,
  isKnown,
  isEstimated,
  isMissing
}: ReturnType<typeof agentSessionSpend>): TaskCost | null {
  return isMissing && !isKnown
    ? null
    : { micros, quality: isMissing ? 'partial' : isEstimated ? 'estimated' : 'reported' }
}

export function delegationHostPorts(
  host: StructuredAgentSessionHost,
  engine: ConsultEngine,
  settings?: () => { delegationRouting?: unknown }
): DelegationHostPorts {
  return {
    engine,
    journalDatabase: () => host.deps.journalDatabase,
    workspaceFolder: async (sessionId) =>
      (await hostTurnWorkspace(host.deps, sessionId))?.directory ?? null,
    // a new chat's record has no model until its first message pins one
    leadModel: async (sessionId) =>
      host.deps.store.getRecord(sessionId)?.options?.model ??
      ((await host.readOptions(sessionId)).current.model || null),
    sessionCost: async (sessionId) =>
      costOf(agentSessionSpend((await host.conversationJournal(sessionId)).snapshot().items)),
    hasExited: async (sessionId) => {
      const { store, probeOwner, logger } = host.deps
      if (!exited(sessionId) && probeOwner) {
        // ends the program of an earlier start of Quirky, if one is still there
        await resolveStructuredSessionRecovery(
          { store, probeRecord: probeOwner, now: Date.now },
          sessionId
        ).catch((error: unknown) =>
          logger.warn('the program of a delegated task could not be looked up', {
            scope: 'delegation',
            sessionId,
            error
          })
        )
      }
      return exited(sessionId)
    },
    modelRouting: async (leadSessionId, leadAgent, leadModel) => {
      const preferences = normalizeDelegationRoutingPreferences(settings?.().delegationRouting)
      const leadRef = leadModel ? { agent: leadAgent, model: leadModel } : null
      const namedRefs: DelegationModelRef[] = [...preferences.fallback]
      for (const role of DELEGATION_ROUTING_ROLES) {
        namedRefs.push(...(preferences.roles[role] ?? []))
      }
      const agents = [leadAgent, ...new Set(namedRefs.map(({ agent }) => agent))]
      const candidates: DelegationModelCandidate[] = []
      let catalogKnown = false
      for (const agent of agents) {
        const modelIds = await modelIdsOf(host, leadSessionId, agent, leadAgent).catch(
          () => [] as string[]
        )
        if (agent === leadAgent && modelIds.length > 0) {
          catalogKnown = true
        }
        const availability = isStructuredAgentId(agent) ? engine.ports.availability(agent) : null
        // Only a proven-available harness counts: unknown availability is not permission.
        const proven = availability?.state === 'available'
        for (const model of modelIds) {
          candidates.push({
            ref: { agent, model },
            available: proven,
            ...(proven ? {} : { problem: 'availability-not-proven' }),
            contextWindowTokens: null,
            privacy: null,
            price: priceOf(model),
            flat: false
          })
        }
      }
      const spent =
        preferences.budgetMicros === null
          ? null
          : await costOfSession(host, leadSessionId).catch(() => null)
      return {
        preferences,
        leadRef,
        candidates,
        // A configured cap with unmeasured spend reserves everything: unknown spend is
        // never unlimited, so nothing more may start until the spend can be measured.
        budgetRemainingMicros:
          preferences.budgetMicros === null
            ? null
            : spent === null
              ? 0
              : Math.max(0, preferences.budgetMicros - spent),
        catalogKnown
      }
    }
  }
}

async function costOfSession(
  host: StructuredAgentSessionHost,
  sessionId: string
): Promise<number | null> {
  const spent = costOf(
    agentSessionSpend((await host.conversationJournal(sessionId)).snapshot().items)
  )
  return spent?.micros ?? null
}

async function modelIdsOf(
  host: StructuredAgentSessionHost,
  leadSessionId: string,
  agent: string,
  leadAgent: string
): Promise<string[]> {
  if (agent === leadAgent) {
    return (await host.readOptions(leadSessionId)).models.map(({ id }) => id)
  }
  const catalog = host.deps.modelCatalog
  if (!catalog) {
    return []
  }
  const listed = await catalog
    .read({ agent, sessionId: leadSessionId, savedOnly: true })
    .catch(() => null)
  return listed === null || listed.origin === 'unknown' ? [] : listed.models.map(({ id }) => id)
}

function priceOf(model: string): DelegationModelCandidate['price'] {
  const bare = model.slice(model.lastIndexOf('/') + 1)
  const price =
    mercuryModelPrice(MERCURY_PRICE_BOOK, model) ?? mercuryModelPrice(MERCURY_PRICE_BOOK, bare)
  return price ? { inputPerMillionUsd: price.input, outputPerMillionUsd: price.output } : null
}
