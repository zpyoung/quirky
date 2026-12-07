// What every harness's permission and launch paths ask before treating a session as a consult
// peer: read-only, unattended, without visuals or shared skills. The host installs the one source
// for its process, and each decision reads it again so a Start fresh is seen at once.

import type { AgentSessionPeerOf } from '../../shared/consult/consult-peer-record'
import type { StructuredAgentLaunchBasis } from '../runtime/structured-agent-launch-composition'

/** What a peer hears when it asks a question: nobody is there to answer. */
export const CONSULT_PEER_QUESTION_REPLY = "you're being consulted; answer from what you have"

/** What a peer hears when a tool call is refused. */
export const CONSULT_PEER_READ_ONLY_REASON =
  "you're being consulted and are read-only; answer from what you have"

type ConsultPeerSource = (sessionId: string) => AgentSessionPeerOf | undefined

let installedSource: ConsultPeerSource | null = null

/** Installs the host's record lookup, or removes it with null. */
export function installConsultPeerSource(source: ConsultPeerSource | null): void {
  installedSource = source
}

/** Whether a record is held to the peer rules: any `peerOf`, retired too, so a retired peer whose
 *  child still runs, or that relaunches, never regains write tools or a person to ask. */
export function isConsultPeerRecord(
  peerOf: AgentSessionPeerOf | undefined
): peerOf is AgentSessionPeerOf {
  return peerOf !== undefined
}

/** Whether the session is held to the peer rules, read from the store now. */
export function isConsultPeerSession(sessionId: string): boolean {
  return isConsultPeerRecord(installedSource?.(sessionId))
}

/** A peer's launch asks, and gets no visuals and no shared skills; anyone else's basis is
 *  returned as is. */
export function consultPeerLaunchBasis(
  basis: StructuredAgentLaunchBasis
): StructuredAgentLaunchBasis {
  if (!isConsultPeerRecord(basis.record.peerOf)) {
    return basis
  }
  return {
    ...basis,
    permissionMode: 'ask',
    visuals: () => Promise.resolve(null),
    sharedSkills: () => Promise.resolve(null)
  }
}
