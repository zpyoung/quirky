import { Text, View } from 'react-native'
import { AtSign } from 'lucide-react-native'
import type { AgentJournalMentionItem } from '../../../src/shared/agent-session-mention-item'
import { MobileMarkdown } from '../components/MobileMarkdown'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { mobileMentionHeading } from './mobile-native-chat-mentions'
import { scaledType } from './mobile-native-chat-message-styles'

/**
 * A ping this chat sent to another agent, or the display-only reply to one the person sent. Set
 * apart from the agent's own prose and named by handle, like another agent's message.
 */
export function MobileNativeChatMentionRow({
  mention,
  fontScale = 1,
  onOpenFile,
  onLongPress
}: {
  mention: AgentJournalMentionItem
  fontScale?: number
  onOpenFile?: (relativePath: string) => void
  onLongPress?: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  const incoming = mention.direction === 'incoming'
  return (
    <View style={[styles.row, incoming && styles.incoming]}>
      <View style={styles.heading}>
        <AtSign
          size={12 * fontScale}
          color={incoming ? colors.accent : colors.textMuted}
          strokeWidth={2}
        />
        <Text style={[styles.label, scaledType(typography.metaSize, fontScale)]} numberOfLines={1}>
          {mobileMentionHeading(mention)}
        </Text>
      </View>
      <MobileMarkdown
        content={mention.text}
        rangeSelectable
        textScale={fontScale}
        onOpenFile={onOpenFile}
        onLongPress={onLongPress}
      />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  row: {
    gap: spacing.xs,
    paddingLeft: spacing.md,
    borderLeftWidth: 2,
    borderLeftColor: colors.borderSubtle
  },
  incoming: { borderLeftColor: colors.accent },
  heading: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  label: { flexShrink: 1, color: colors.textMuted }
}))
