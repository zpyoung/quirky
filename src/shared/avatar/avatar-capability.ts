/** Published by the host that runs the avatar; gates every `avatar.*` method. */
export const AVATAR_RUNTIME_CAPABILITY = 'avatar.v1' as const

/** Published by every host with an avatar hold; gates every `avatarInbox.*` method. */
export const AVATAR_INBOX_CAPABILITY = 'avatar-inbox.v1' as const
