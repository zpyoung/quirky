import type { MobileNativeChatVisualSource } from '../mobile-native-chat-visual-read'

/** Where one chat's candidates are read from, and whether its host copies them out. */
export type MobileCandidateSource = MobileNativeChatVisualSource & {
  candidateExports: boolean
  candidateObjective: boolean
}
