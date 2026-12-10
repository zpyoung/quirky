import type { TextInput, TextInputProps } from 'react-native'
import { colors } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

export type MobileNativeChatComposerDictationPreview = {
  readonly before: string
  readonly text: string
  readonly after: string
}

/** The composer's text field on both platforms: a TextInput that draws a leading skill or live dictation in place. */
export type MobileNativeChatComposerFieldProps = Omit<
  TextInputProps,
  'value' | 'children' | 'onScroll' | 'style'
> & {
  value: string
  /** The skill the draft leads with, drawn highlighted in place. */
  skillToken: string | null
  /** Live words heard so far, drawn muted in place without mutating the controlled draft. */
  dictationPreview?: MobileNativeChatComposerDictationPreview | null
  onWebPaste?: (event: React.ClipboardEvent<HTMLTextAreaElement>) => void
  ref?: React.Ref<TextInput>
}

/** The picked skill at the start of the draft. Same font as the text around it: on the page a copy
 *  over the field draws it, so the token must take the width the field gives it. */
export const mobileNativeChatComposerSkillStyles = themedStyleSheet(() => ({
  token: {
    color: colors.skillToken,
    backgroundColor: colors.skillTokenSurface
  },
  dictationPreview: {
    color: colors.textMuted
  }
}))
