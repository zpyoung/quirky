// `/debate @@peer [rounds] <topic>`, read the same way by the desktop composer and the phone. Pure.

import { DEBATE_ROUNDS_MAX, DEBATE_ROUNDS_MIN } from './consult-limits'
import { parsePeerMentions } from './consult-peer-mention'
import type { PeerRefOrName } from './consult-saved-peer'

/** What a `/debate` draft starts with, and what picking the command fills in before its `@@`. */
export const DEBATE_COMMAND_PREFIX = '/debate '

/** Whether the draft starts a `/debate`, whether or not it is well formed. */
export function isDebateDraft(text: string): boolean {
  return /^\/debate(?:\s|$)/.test(text.trimStart())
}

/**
 * Reads a whole-draft `/debate @@peer [rounds] <topic>`. The peer is one `@@` token, a saved name or
 * `<harness>/<model>`, resolved by the host. A number right after the peer is the rounds only
 * when it is an integer in the allowed range and a topic follows; any other number belongs to the
 * topic, so `/debate @@neon 2024 plans` is not clamped or refused. Null when there is no peer or no topic.
 */
export function parseDebateCommand(
  text: string
): { peer: PeerRefOrName; rounds?: number; topic: string } | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith(DEBATE_COMMAND_PREFIX)) {
    return null
  }
  const rest = trimmed.slice(DEBATE_COMMAND_PREFIX.length).trimStart()
  const mention = parsePeerMentions(rest).mentions[0]
  if (!mention || mention.from !== 0) {
    return null
  }
  const afterPeer = rest.slice(mention.to).replace(/^[,:]?\s*/, '')
  const roundsMatch = /^(\d+)\s+(\S[\s\S]*)$/.exec(afterPeer)
  const rounds = roundsMatch ? Number(roundsMatch[1]) : null
  const peer = { kind: 'name' as const, name: mention.token }
  if (
    roundsMatch?.[2] !== undefined &&
    rounds !== null &&
    rounds >= DEBATE_ROUNDS_MIN &&
    rounds <= DEBATE_ROUNDS_MAX
  ) {
    return { peer, rounds, topic: roundsMatch[2].trim() }
  }
  return afterPeer === '' ? null : { peer, topic: afterPeer.trim() }
}
