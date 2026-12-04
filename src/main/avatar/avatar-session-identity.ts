/**
 * Which agent session is this host's avatar, for code that must recognize it without depending on
 * the avatar runtime, such as RPC admission. The runtime registers a provider at startup and clears
 * it on teardown. Until then every reader sees no avatar, so nothing changes while the avatar is off.
 */
export type AvatarSessionIdProvider = () => string | null

const NO_AVATAR: AvatarSessionIdProvider = () => null

let provider: AvatarSessionIdProvider = NO_AVATAR

/** Registers the source of the avatar's current session id; null restores "no avatar". */
export function setAvatarSessionIdProvider(next: AvatarSessionIdProvider | null): void {
  provider = next ?? NO_AVATAR
}

/** The avatar's current Quirky session id, or null when no avatar runs on this host. */
export function currentAvatarSessionId(): string | null {
  return provider()
}
