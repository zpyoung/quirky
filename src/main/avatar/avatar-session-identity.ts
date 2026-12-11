/**
 * Which agent sessions are this host's avatar, for code that must recognize them without depending
 * on the avatar runtime, such as RPC admission and orchestration delivery. The runtime registers an
 * identity at startup and clears it on teardown. Until then every reader sees no avatar, so nothing
 * changes while the avatar is off.
 */
export type AvatarSessionIdentity = {
  /** The avatar's running session id, or null when no avatar runs. */
  currentSessionId: () => string | null
  /** A replacement being launched, or an avatar session that was replaced. */
  isAvatarSession?: (sessionId: string) => boolean
  /** Protects older chats in the reserved home without identifying them as the avatar. */
  isInAvatarHome?: (sessionId: string) => boolean
  /** Every id that names the avatar's home workspace, empty before it exists. */
  homeWorkspaceIds?: () => readonly string[]
}

/** Shorthand for an identity that only knows the current session id. */
export type AvatarSessionIdProvider = () => string | null

const NO_AVATAR: AvatarSessionIdentity = { currentSessionId: () => null }

let identity: AvatarSessionIdentity = NO_AVATAR

/** Registers the source of the avatar's session identity; null restores "no avatar". */
export function setAvatarSessionIdProvider(
  next: AvatarSessionIdentity | AvatarSessionIdProvider | null
): void {
  identity =
    next === null ? NO_AVATAR : typeof next === 'function' ? { currentSessionId: next } : next
}

/** The avatar's current Quirky session id, or null when no avatar runs on this host. */
export function currentAvatarSessionId(): string | null {
  return identity.currentSessionId()
}

/** Whether a session id is, was or is about to be the avatar's on this host. */
export function isAvatarSession(sessionId: string): boolean {
  const id = sessionId.trim()
  if (id.length === 0) {
    return false
  }
  return id === identity.currentSessionId() || (identity.isAvatarSession?.(id) ?? false)
}

/** Whether an ordinary agent may not target this chat, including old chats in the reserved home. */
export function isProtectedAvatarSession(sessionId: string): boolean {
  const id = sessionId.trim()
  return id.length > 0 && (isAvatarSession(id) || identity.isInAvatarHome?.(id) === true)
}

/** Whether a workspace id names the avatar's home workspace. */
export function isAvatarHomeWorkspace(workspaceId: string): boolean {
  const id = workspaceId.trim()
  return id.length > 0 && (identity.homeWorkspaceIds?.().includes(id) ?? false)
}

/** Which sessions run as bots under the gate, registered by the bot runtime. */
export type BotSessionIdentity = {
  /** Whether any bot exists; until one does, the boundary does nothing extra for bots. */
  active: () => boolean
  isBotSession: (sessionId: string) => boolean
  homeWorkspaceIds: () => readonly string[]
}

let botIdentity: BotSessionIdentity | null = null

/** Registers the bot runtime's session identity; null when no bot runtime runs. */
export function setBotSessionIdentity(next: BotSessionIdentity | null): void {
  botIdentity = next
}

/** Whether any gated session (the avatar or a bot) may exist on this host right now. */
export function hasGatedSessions(): boolean {
  return identity.currentSessionId() !== null || (botIdentity?.active() ?? false)
}

/**
 * Whether a chat is protected because it runs under the gate or is in the reserved avatar home.
 * Only you and Quirky itself may add to it; nothing outside main may speak as it.
 */
export function isGatedSession(sessionId: string): boolean {
  const id = sessionId.trim()
  return (
    id.length > 0 &&
    ((botIdentity?.active() === true && botIdentity.isBotSession(id)) ||
      isProtectedAvatarSession(id))
  )
}

/** Whether a workspace id names the avatar's home or a bot's home. */
export function isGatedHomeWorkspace(workspaceId: string): boolean {
  const id = workspaceId.trim()
  return (
    id.length > 0 &&
    (isAvatarHomeWorkspace(id) ||
      (botIdentity?.active() === true && botIdentity.homeWorkspaceIds().includes(id)))
  )
}
