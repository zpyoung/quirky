import { z } from 'zod'

/** A chat that serves another chat as its peer, as the host's options answer names it. */
export type MobilePeerSession = {
  leadSessionId: string
  name: string
  /** What Start fresh names; null from a host that doesn't send it. */
  peerKey: string | null
  /** Start fresh, a rewind or a fork ended this session: it takes no more consults. */
  retired: boolean
  /** It works on one task of the lead's chat, so it takes no consults and no Start fresh. */
  delegated?: boolean
}

const PeerAnswer = z.looseObject({
  leadSessionId: z.string().min(1),
  name: z.string(),
  peerKey: z.string().min(1).optional(),
  retired: z.boolean().optional(),
  delegated: z.boolean().optional()
})

/** The `peer` of an `agentSession.options` answer. Absent (an older host), null or unreadable all
 *  read as an ordinary chat, which keeps its composer. */
export function readMobilePeerSession(peer: unknown): MobilePeerSession | null {
  const parsed = PeerAnswer.safeParse(peer)
  if (!parsed.success) {
    return null
  }
  const { leadSessionId, name, peerKey, retired, delegated } = parsed.data
  return {
    leadSessionId,
    name,
    peerKey: peerKey ?? null,
    retired: retired === true,
    ...(delegated ? { delegated } : {})
  }
}
