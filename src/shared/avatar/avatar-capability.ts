/** Published by the host that runs the avatar; gates every `avatar.*` method. */
export const AVATAR_RUNTIME_CAPABILITY = 'avatar.v1' as const

/** Published by every host with an avatar hold; gates every `avatarInbox.*` method. */
export const AVATAR_INBOX_CAPABILITY = 'avatar-inbox.v1' as const

/** Published by every host that serves the avatar's agent read, message and question methods. */
export const AVATAR_AGENT_CAPABILITY = 'avatar-agent.v1' as const

/** Sent by clients that render a verified hold and may answer it. */
export const AVATAR_VERIFIED_HOLD_CAPABILITY = 'avatar-verified-hold.v1' as const

/** Published by every host that keeps a Needs you ledger; gates every `needsYou.*` method. */
export const NEEDS_YOU_CAPABILITY = 'needs-you.v1' as const
