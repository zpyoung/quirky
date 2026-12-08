/** Published by the host that runs the avatar; gates every `avatar.*` method. */
export const AVATAR_RUNTIME_CAPABILITY = 'avatar.v1' as const

/** Published by every host with an avatar hold; gates every `avatarInbox.*` method. */
export const AVATAR_INBOX_CAPABILITY = 'avatar-inbox.v1' as const

/** Published by every host that keeps a Needs you ledger; gates every `needsYou.*` method. */
export const NEEDS_YOU_CAPABILITY = 'needs-you.v1' as const
