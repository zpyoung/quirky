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
import { DelegationLedger } from './delegation-ledger'
import { piDurableModelExecutesInProcess } from '../../pi-durable/durable-model-access'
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

/** Only a safe positive integer from a trusted listing counts; anything else stays unknown. */
function safeContextWindow(value: number | null): number | null {
  return value !== null && Number.isSafeInteger(value) && value > 0 ? value : null
}

export function delegationHostPorts(
  host: StructuredAgentSessionHost,
  engine: ConsultEngine,
  settings?: () => { delegationRouting?: unknown },
  executesInProcess: (agent: string, model: string) => boolean = piDurableModelExecutesInProcess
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
      if (!preferences.enabled) {
        // Off: no catalog probes, no spend reads. Null is the only legacy path, and it is
        // reached only from this proven-off branch, never from a failed enabled check.
        return null
      }
      const leadRef = leadModel ? { agent: leadAgent, model: leadModel } : null
      const namedRefs: DelegationModelRef[] = [...preferences.fallback]
      for (const role of DELEGATION_ROUTING_ROLES) {
        namedRefs.push(...(preferences.roles[role] ?? []))
      }
      const agents = [leadAgent, ...new Set(namedRefs.map(({ agent }) => agent))]
      // Privacy comes only from revalidating in-process execution on this host at use; listing
      // rows and catalog votes never prove it, and no proof fails closed downstream.
      const candidates: DelegationModelCandidate[] = []
      let catalogKnown = false
      for (const agent of agents) {
        const modelIds = await modelIdsOf(
          host,
          leadSessionId,
          agent,
          leadAgent,
          executesInProcess
        ).catch(() => [])
        if (agent === leadAgent && modelIds.length > 0) {
          catalogKnown = true
        }
        const availability = isStructuredAgentId(agent) ? engine.ports.availability(agent) : null
        // Only a proven-available harness counts: unknown availability is not permission.
        const proven = availability?.state === 'available'
        for (const model of modelIds) {
          candidates.push({
            ref: { agent, model: model.id },
            available: proven,
            ...(proven ? {} : { problem: 'availability-not-proven' }),
            contextWindowTokens: safeContextWindow(model.contextWindowTokens),
            privacy: model.endpointLocality,
            price: priceOf(model.id),
            flat: false
          })
        }
      }
      // The lead's own model is proven approved and available by the running chat itself,
      // even when no catalog listing names it. Every other model needs the listing above.
      if (
        leadRef !== null &&
        !candidates.some(
          (each) => each.ref.agent === leadRef.agent && each.ref.model === leadRef.model
        )
      ) {
        candidates.push({
          ref: leadRef,
          available: true,
          contextWindowTokens: null,
          privacy: null,
          price: priceOf(leadRef.model),
          flat: false
        })
      }
      const cap = preferences.budgetMicros
      let budgetRemainingMicros: number | null = null
      if (cap !== null) {
        const leadSpend = await costOfSession(host, leadSessionId).catch(() => null)
        const settledSpend = settledDelegateSpendOf(host, leadSessionId)
        // A configured cap with unmeasured spend reserves everything: unknown spend is
        // never unlimited. Settled delegate spend counts even though it never reached
        // the lead's journal.
        budgetRemainingMicros =
          leadSpend === null || settledSpend === null
            ? 0
            : Math.max(0, cap - leadSpend - settledSpend)
      }
      return { preferences, leadRef, candidates, budgetRemainingMicros, catalogKnown }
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
  leadAgent: string,
  executesInProcess: (agent: string, model: string) => boolean
): Promise<{ id: string; contextWindowTokens: number | null; endpointLocality: 'local' | null }[]> {
  if (agent === leadAgent) {
    // Revalidated at use against this host's own authority; the row's locality vote is never trusted.
    return (await host.readOptions(leadSessionId)).models.map((model) => ({
      id: model.id,
      contextWindowTokens: model.contextWindowTokens ?? null,
      endpointLocality: executesInProcess(agent, model.id) ? 'local' : null
    }))
  }
  const catalog = host.deps.modelCatalog
  if (!catalog) {
    return []
  }
  const listed = await catalog
    .read({ agent, sessionId: leadSessionId, savedOnly: true })
    .catch(() => null)
  if (listed === null || listed.origin === 'unknown') {
    return []
  }
  // Another agent's catalog listing proves nothing about this host executing the model itself.
  return listed.models.map((model) => ({
    id: model.id,
    contextWindowTokens: model.contextWindowTokens ?? null,
    endpointLocality: null
  }))
}

function priceOf(model: string): DelegationModelCandidate['price'] {
  const bare = model.slice(model.lastIndexOf('/') + 1)
  const price =
    mercuryModelPrice(MERCURY_PRICE_BOOK, model) ?? mercuryModelPrice(MERCURY_PRICE_BOOK, bare)
  return price ? { inputPerMillionUsd: price.input, outputPerMillionUsd: price.output } : null
}

function settledDelegateSpendOf(
  host: StructuredAgentSessionHost,
  leadSessionId: string
): number | null {
  try {
    return new DelegationLedger(() => host.deps.journalDatabase, Date.now).spentMicrosForLead(
      leadSessionId
    )
  } catch {
    return null
  }
}
