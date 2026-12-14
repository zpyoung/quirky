// Which structured sessions are Avatar or Bot chats that run on Mercury, as the runtimes that own
// them say. The Mercury chat agent starts nothing these runtimes don't name: any other session is
// refused before an owner is touched.

import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import type { MercuryToolScope } from '../mercury-tools/mercury-tool-contract'

export type MercurySupervisorSession = {
  slot: MercuryProfileSlot
  /** The chat's title on the Mercury session it creates. */
  title: string
  /** What this chat may do through Quirky's tools, whatever its profile is offered. */
  tools: MercuryToolScope
}

type Resolver = (sessionId: string) => MercurySupervisorSession | null

/** A session no Avatar or Bot runtime bound to Mercury, which the supervisor never starts. */
export class MercurySessionUnboundError extends Error {
  constructor() {
    super('Mercury runs only the Avatar and Bot chats Quirky starts for it.')
    this.name = 'MercurySessionUnboundError'
  }
}

const resolvers: { avatar: Resolver | null; bot: Resolver | null } = { avatar: null, bot: null }

export function bindMercurySupervisorSessions(
  kind: 'avatar' | 'bot',
  resolver: Resolver | null
): void {
  resolvers[kind] = resolver
}

export function resolveMercurySupervisorSession(
  sessionId: string
): MercurySupervisorSession | null {
  return resolvers.avatar?.(sessionId) ?? resolvers.bot?.(sessionId) ?? null
}
