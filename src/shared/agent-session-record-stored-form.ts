/**
 * An agent-session record between its stored row and memory. The stored row keeps what older
 * builds read: Claude and Codex handles in their typed form and lease values only they wrote.
 */

import {
  leaseCarriesLegacyHandoffValues,
  normalizeLegacyHandoffLease,
  type PersistedAgentSessionRecord
} from './agent-session-legacy-handoff-lease'
import {
  decodePersistedAgentSessionProviderHandleChain,
  encodePersistedAgentSessionProviderHandleChain
} from './agent-session-provider-handle'
import type { AgentSessionRecord } from './agent-session-record'
import {
  decodePersistedAgentSessionDormantSegment,
  encodeAgentSessionDormantSegment,
  type AgentSessionDormantSegment
} from './agent-session-segment'

/** Reads the stored segments of a row into their in-memory form. */
function decodeDormantSegments(stored: unknown): AgentSessionDormantSegment[] {
  if (!Array.isArray(stored)) {
    throw new Error('agent_session_dormant_segment_invalid')
  }
  return stored.map((segment) => {
    const decoded = decodePersistedAgentSessionDormantSegment(segment)
    if (!decoded) {
      throw new Error('agent_session_dormant_segment_invalid')
    }
    return decoded
  })
}

/** The in-memory record, plus whether decode changed anything the store must write back. A
 *  handle's stored form is not such a change: every build writes it the same way. */
export function decodePersistedAgentSessionRecord(record: PersistedAgentSessionRecord): {
  record: AgentSessionRecord
  normalized: boolean
} {
  const providerHandleChain = decodePersistedAgentSessionProviderHandleChain(
    record.providerHandleChain
  )
  if (!providerHandleChain) {
    throw new Error('agent_session_provider_handle_invalid')
  }
  const { sleptAt } = record
  const dormantSegments =
    record.dormantSegments === undefined ? undefined : decodeDormantSegments(record.dormantSegments)
  const validSleep = typeof sleptAt === 'number' && Number.isFinite(sleptAt) && sleptAt > 0
  // spread the stored row first so its key order survives: a rewrite is then byte for byte the row it read
  const decoded: AgentSessionRecord = {
    ...record,
    providerHandleChain,
    lease: normalizeLegacyHandoffLease(record.lease),
    dormantSegments
  }
  if (dormantSegments === undefined) {
    delete decoded.dormantSegments
  }
  if (!validSleep) {
    delete decoded.sleptAt
  }
  return {
    record: decoded,
    normalized:
      leaseCarriesLegacyHandoffValues(record.lease) || (sleptAt !== undefined && !validSleep)
  }
}

/** The record as a row stores it; Claude and Codex handles keep the typed form older builds read. */
export function encodeAgentSessionRecord(record: AgentSessionRecord): PersistedAgentSessionRecord {
  return {
    ...record,
    providerHandleChain: encodePersistedAgentSessionProviderHandleChain(record.providerHandleChain),
    ...(record.dormantSegments === undefined
      ? {}
      : { dormantSegments: record.dormantSegments.map(encodeAgentSessionDormantSegment) })
  }
}
