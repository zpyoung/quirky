import { createPromptDismissalStore } from '../../../../../shared/prompt-dismissal-store'

/** "Not now" hides a rule for this app session, even when its card moves to another turn. */
export const avatarRuleSuggestionDismissals = createPromptDismissalStore<boolean>()
