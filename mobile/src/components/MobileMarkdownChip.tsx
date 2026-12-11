import type { TextProps } from 'react-native'
import type { NativeChatChipTarget } from '../../../src/shared/native-chat-chip-scan'
import { translate } from '../i18n/mobile-i18n'
import { styles, type MarkdownTone } from './mobile-markdown-styles'
import { MarkdownText } from './mobile-markdown-text'

function accessibilityLabel(target: NativeChatChipTarget, text: string): string {
  switch (target.kind) {
    case 'issue':
      return translate('mobile.markdown.chip.issue', 'Open issue {{text}}', { text })
    case 'pr':
      return translate('mobile.markdown.chip.pr', 'Open pull request {{text}}', { text })
    case 'commit':
      return translate('mobile.markdown.chip.commit', 'Open commit {{text}}', { text })
    case 'path':
      return translate('mobile.markdown.chip.path', 'Open file {{text}}', { text })
  }
}

/**
 * A resolved issue, pull request or commit mention in prose, drawn as an inline code-styled span
 * showing exactly the written text, so selection and copy read the same as the reply.
 */
export function MobileMarkdownChip({
  text,
  target,
  tone,
  textScale,
  outer,
  onOpen
}: {
  text: string
  target: NativeChatChipTarget
  tone: MarkdownTone
  textScale: number
  outer: TextProps['style']
  onOpen: (target: NativeChatChipTarget) => void
}) {
  const size = textScale !== 1 ? { fontSize: styles.inlineCode.fontSize * textScale } : null
  return (
    <MarkdownText
      style={[outer, styles.inlineCode, size, tone.inlineCode, styles.inlineCodeLink, tone.link]}
      accessibilityRole="link"
      accessibilityLabel={accessibilityLabel(target, text)}
      onPress={() => onOpen(target)}
    >
      {text}
    </MarkdownText>
  )
}
