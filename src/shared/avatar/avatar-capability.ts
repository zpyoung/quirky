/** Published by the host that runs the avatar; gates every `avatar.*` method. */
export const AVATAR_RUNTIME_CAPABILITY = 'avatar.v1' as const

/** Published by every host with an avatar hold; gates every `avatarInbox.*` method. */
export const AVATAR_INBOX_CAPABILITY = 'avatar-inbox.v1' as const

/** The owner accepts a scoped list of avatar-started work with its presence lease. */
export const AVATAR_INBOX_TRACKED_WORK_CAPABILITY = 'avatar-inbox.tracked-work.v1' as const

export const AVATAR_INBOX_LIAISON_RULES_CAPABILITY = 'avatar-inbox.liaison-rules.v1' as const

/** Published by every host that serves the avatar's agent read, message and question methods. */
export const AVATAR_AGENT_CAPABILITY = 'avatar-agent.v1' as const

/** Sent by clients that render a verified hold and may answer it. */
export const AVATAR_VERIFIED_HOLD_CAPABILITY = 'avatar-verified-hold.v1' as const

/** Published by every host that keeps a Needs you ledger; gates every `needsYou.*` method. */
export const NEEDS_YOU_CAPABILITY = 'needs-you.v1' as const

/** Native chat cards can answer the exact revision of an item through Needs you. */
export const NEEDS_YOU_CHAT_PROMPTS_CAPABILITY = 'needs-you.chat-prompts.v1' as const
