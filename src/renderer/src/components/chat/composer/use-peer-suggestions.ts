import { useEffect, useMemo, useState } from 'react'
import { resolveSavedPeer } from '../../../../../shared/consult/consult-saved-peer'
import type {
  AgentSessionConsultRosterResult,
  ConsultRosterPeer
} from '../../../../../shared/rpc-contract/consult-params'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'
import { useAppStore } from '@/store'
import { buildPeerSuggestions, type PeerHarnessOption } from './peer-suggestions'
import type { Suggestion } from './SuggestionList'
import { harnessUnavailableWords, useHostHarnessCatalog } from './use-host-harness-catalog'

/** The chat whose consult roster and host the `@@` picker reads; absent when consults are not served. */
export type PeerPickerSource = { target: RuntimeClientTarget; sessionId: string }

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

/**
 * The chat's consult roster, read each time `active` turns true. If the read fails, saved peers
 * come from Settings with their availability unknown, so a refusal comes from the host instead.
 */
export function useConsultRoster(
  source: PeerPickerSource | undefined,
  active: boolean
): readonly ConsultRosterPeer[] {
  const target = source?.target ?? LOCAL_TARGET
  const sessionId = source?.sessionId
  const savedInSettings = useAppStore((state) => state.settings?.consultPeers)
  const [roster, setRoster] = useState<readonly ConsultRosterPeer[] | null>(null)

  useEffect(() => {
    if (!active || sessionId === undefined) {
      return
    }
    let stale = false
    callStructuredAgentSession<AgentSessionConsultRosterResult>(
      target,
      'agentSession.consult.roster',
      { leadSessionId: sessionId }
    )
      .then((result) => {
        if (!stale) {
          setRoster(result.peers)
        }
      })
      .catch(() => {
        if (!stale) {
          setRoster(null)
        }
      })
    return () => {
      stale = true
    }
  }, [active, sessionId, target])

  const peers = useMemo<readonly ConsultRosterPeer[]>(
    () =>
      roster ??
      (savedInSettings ?? []).map((peer) => ({
        ...resolveSavedPeer(peer),
        unavailableReason: null
      })),
    [roster, savedInSettings]
  )
  return peers
}

/**
 * The `@@` picker rows for `query`. Reads the chat's roster each time the picker opens; if the read
 * fails, saved peers come from Settings with their availability unknown. Ad hoc harness rows come
 * from the roster (`saved === false`, no model). Idle (no rows, no reads)
 * unless `source` is given and `open` is true.
 */
export function usePeerSuggestions(args: {
  source: PeerPickerSource | undefined
  open: boolean
  query: string
}): Suggestion[] {
  const { source, open, query } = args
  const active = source !== undefined && open
  const target = source?.target ?? LOCAL_TARGET
  const catalog = useHostHarnessCatalog(target, { hold: active })
  const peers = useConsultRoster(source, active)
  const harnesses = useMemo<PeerHarnessOption[]>(() => {
    const hostRows = peers.filter((entry) => !entry.saved && entry.model === '')
    if (hostRows.length > 0) {
      return hostRows.map((entry) => ({
        agent: entry.agent,
        unavailableReason: entry.unavailableReason
      }))
    }
    // a failed roster read leaves no host rows, so the harness list stands in
    return catalog.harnesses.map((harness) => ({
      agent: harness.agent,
      unavailableReason:
        harness.state === 'available'
          ? null
          : harnessUnavailableWords(harness.reason, catalog.hostLabel)
    }))
  }, [peers, catalog.harnesses, catalog.hostLabel])

  const slash = query.indexOf('/')
  const modelAgent = slash !== -1 ? query.slice(0, slash) : null
  const { prepare } = catalog
  useEffect(() => {
    if (active && modelAgent !== null) {
      prepare(modelAgent)
    }
  }, [active, modelAgent, prepare])

  return useMemo(
    () =>
      active
        ? buildPeerSuggestions({
            query,
            peers,
            harnesses,
            modelsOf: catalog.modelsOf,
            catalogSettled: catalog.catalogSettled
          })
        : [],
    [active, query, peers, harnesses, catalog.modelsOf, catalog.catalogSettled]
  )
}
