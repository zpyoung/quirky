// What every harness's permission and launch paths ask before treating a session as read-only and
// unattended: a consult peer, or a chat a plugin started to only read. The host installs the one
// source for its process, and each decision reads it again so a Start fresh is seen at once.

import { isReadOnlyChat } from '../../shared/agent-session-launch-bounds'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type { StructuredAgentLaunchBasis } from '../runtime/structured-agent-launch-composition'

/** What a peer hears when it asks a question: nobody is there to answer. */
export const CONSULT_PEER_QUESTION_REPLY = "you're being consulted; answer from what you have"

/** What a peer hears when a tool call is refused. */
export const CONSULT_PEER_READ_ONLY_REASON =
  "you're being consulted and are read-only; answer from what you have"

/** What a read-only chat hears, whether it asks a question or is refused a tool. */
export const READ_ONLY_CHAT_REASON = 'This session is read-only; answer from what you have.'

export type ReadOnlyHold = 'consult-peer' | 'read-only-chat'
type HeldRecord = Pick<AgentSessionRecord, 'peerOf' | 'launchBounds'>
type ReadOnlySessionSource = (sessionId: string) => HeldRecord | null | undefined

let installedSource: ReadOnlySessionSource | null = null

/** Installs the host's record lookup, or removes it with null. */
export function installReadOnlySessionSource(source: ReadOnlySessionSource | null): void {
  installedSource = source
}

/** Why a record is held to reading, or null when it isn't. Any `peerOf` holds, retired too, so a
 *  retired peer whose child still runs, or that relaunches, never regains write tools or a person
 *  to ask. */
export function readOnlyHoldOf(record: HeldRecord | null | undefined): ReadOnlyHold | null {
  if (record?.peerOf !== undefined) {
    return 'consult-peer'
  }
  return record && isReadOnlyChat(record) ? 'read-only-chat' : null
}

/** Why the session is held to reading, read from the store now. */
export function readOnlySessionHold(sessionId: string): ReadOnlyHold | null {
  return readOnlyHoldOf(installedSource?.(sessionId))
}

/** Whether the session is held to reading, read from the store now. */
export function isReadOnlySession(sessionId: string): boolean {
  return readOnlySessionHold(sessionId) !== null
}

/** A held launch asks, and gets no visuals and no shared skills; anyone else's basis is returned
 *  as is. */
export function readOnlyLaunchBasis(basis: StructuredAgentLaunchBasis): StructuredAgentLaunchBasis {
  if (!readOnlyHoldOf(basis.record)) {
    return basis
  }
  return {
    ...basis,
    permissionMode: 'ask',
    visuals: () => Promise.resolve(null),
    sharedSkills: () => Promise.resolve(null)
  }
}
