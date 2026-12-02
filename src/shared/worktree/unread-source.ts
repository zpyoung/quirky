/** Why a workspace is unread: a terminal bell, agent news, or the user's Mark as unread. */
export type UnreadSource = 'agent' | 'user' | 'bell'

export const UNREAD_SOURCES = ['agent', 'user', 'bell'] as const satisfies readonly UnreadSource[]

const UNREAD_SOURCE_RANK: Record<UnreadSource, number> = { bell: 1, agent: 2, user: 3 }

/** Precedence is user > agent > bell; a raise never downgrades the recorded source. */
export function raiseUnreadSource(
  current: UnreadSource | null | undefined,
  next: UnreadSource
): UnreadSource {
  return current && UNREAD_SOURCE_RANK[current] >= UNREAD_SOURCE_RANK[next] ? current : next
}

/**
 * The source a record holds after a write. `requested` undefined leaves it alone, and a lowered
 * flag always clears it so the source is non-null only while unread.
 */
export function resolveUnreadSource(args: {
  isUnread: boolean
  previous: UnreadSource | null | undefined
  requested: UnreadSource | null | undefined
}): UnreadSource | null {
  if (!args.isUnread) {
    return null
  }
  if (args.requested === undefined || args.requested === null) {
    return args.previous ?? null
  }
  return raiseUnreadSource(args.previous, args.requested)
}

export function isUnreadSource(value: unknown): value is UnreadSource {
  return UNREAD_SOURCES.some((source) => source === value)
}
