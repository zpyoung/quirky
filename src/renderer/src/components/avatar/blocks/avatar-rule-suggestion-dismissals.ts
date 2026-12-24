import { createPromptDismissalStore } from '../../../../../shared/prompt-dismissal-store'
import type { AvatarCoverableKind } from '../../../../../shared/avatar/avatar-types'

/** "Not now" hides a rule for this app session, even when its card moves to another turn. */
export const avatarRuleSuggestionDismissals = createPromptDismissalStore<boolean>()

/** The kinds the owner left switched on for a proposed rule, kept across the card's moves. */
export const avatarRuleSuggestionChosenKinds = createPromptDismissalStore<AvatarCoverableKind[]>()
