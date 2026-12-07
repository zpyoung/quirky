import type { AvatarToolProfile } from './avatar-engine-launch'

// kept free of runtime imports: the Claude launch path loads this on every start, and the gate's graph imports that path

/** The one tool Claude reports for the avatar's in-process `quirky` server. */
export const AVATAR_TOOL_FULL_NAME = 'mcp__quirky__quirky'

export const AVATAR_TOOL_DENY_REASON =
  'The avatar has one tool, `quirky`. Every other tool is refused.'

/** Where a session's record says it runs, as the launch resolution sees it. */
export type AvatarLaunchRecord = {
  sessionId: string
  location: { workspaceKind: string; workspaceId: string }
}

/**
 * What the Claude launch path asks the running avatar. `profileFor` is read on every launch of a
 * session (start, resume, and the relaunch after a clear or eviction): it returns the profile for
 * the avatar's live session, null for any other session, and throws for a session in the avatar's
 * home that may not launch (a retired avatar chat, or any chat there while the avatar is off).
 */
export type AvatarLaunchBinding = {
  profileFor(record: AvatarLaunchRecord): AvatarToolProfile | null
  isAvatarSession(sessionId: string): boolean
  observeInit(sessionId: string, reportedTools: unknown): void
}

let binding: AvatarLaunchBinding | null = null

export function bindAvatarLaunch(next: AvatarLaunchBinding | null): void {
  binding = next
}

/** The avatar's profile for this launch, or null when the session isn't the avatar's. */
export function resolveAvatarToolProfile(record: AvatarLaunchRecord): AvatarToolProfile | null {
  return binding?.profileFor(record) ?? null
}

export function isAvatarSession(sessionId: string): boolean {
  return binding?.isAvatarSession(sessionId) ?? false
}

/** Hands a root `system/init` frame of an avatar session to the probe. Any other frame is ignored. */
export function observeAvatarInitFrame(sessionId: string, message: Record<string, unknown>): void {
  if (
    binding === null ||
    message.type !== 'system' ||
    message.subtype !== 'init' ||
    typeof message.parent_tool_use_id === 'string' ||
    !binding.isAvatarSession(sessionId)
  ) {
    return
  }
  binding.observeInit(sessionId, message.tools)
}
