import type { AvatarToolProfile } from './avatar-engine-launch'

// kept free of runtime imports: the Claude launch path loads this on every start, and the gate's graph imports that path

/** The one tool Claude reports for the avatar's in-process `quirky` server. */
export const AVATAR_TOOL_FULL_NAME = 'mcp__quirky__quirky'

export const AVATAR_TOOL_DENY_REASON =
  'This session has one tool, `quirky`. Every other tool is refused.'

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
  reviewHandoverFence?(sessionId: string): (() => boolean) | undefined
}

const bindings: { avatar: AvatarLaunchBinding | null; bot: AvatarLaunchBinding | null } = {
  avatar: null,
  bot: null
}

function liveBindings(): AvatarLaunchBinding[] {
  return [bindings.avatar, bindings.bot].filter(
    (binding): binding is AvatarLaunchBinding => binding !== null
  )
}

export function bindAvatarLaunch(next: AvatarLaunchBinding | null): void {
  bindings.avatar = next
}

/** The bot runtime's binding: bot sessions get the same one-tool profile over the bot catalog. */
export function bindBotLaunch(next: AvatarLaunchBinding | null): void {
  bindings.bot = next
}

/** A review chat's persisted enrollment must still authorize its accepted turns at handoff. */
export function botReviewHandoverFence(sessionId: string): (() => boolean) | undefined {
  return bindings.bot?.reviewHandoverFence?.(sessionId)
}

/**
 * The gated profile for this launch. A registered session's own role wins over workspace-only
 * restrictions; unregistered chats in either reserved home still may not launch.
 */
export function resolveAvatarToolProfile(record: AvatarLaunchRecord): AvatarToolProfile | null {
  const live = liveBindings()
  const owner = live.find((binding) => binding.isAvatarSession(record.sessionId))
  if (owner !== undefined) {
    return owner.profileFor(record)
  }
  for (const binding of live) {
    const profile = binding.profileFor(record)
    if (profile !== null) {
      return profile
    }
  }
  return null
}

/** Whether a session runs under the gate with the one `quirky` tool: the avatar's or a bot's. */
export function isAvatarSession(sessionId: string): boolean {
  return liveBindings().some((binding) => binding.isAvatarSession(sessionId))
}

/** Hands a root `system/init` frame of a gated session to its probe. Any other frame is ignored. */
export function observeAvatarInitFrame(sessionId: string, message: Record<string, unknown>): void {
  if (
    message.type !== 'system' ||
    message.subtype !== 'init' ||
    typeof message.parent_tool_use_id === 'string'
  ) {
    return
  }
  liveBindings()
    .find((binding) => binding.isAvatarSession(sessionId))
    ?.observeInit(sessionId, message.tools)
}
