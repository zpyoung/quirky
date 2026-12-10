import { useContext, useState } from 'react'
import { Pressable, StyleSheet, Text } from 'react-native'
import { ChevronRight, Sparkles } from 'lucide-react-native'
import type { AgentJournalSkillUseItem } from '../../../src/shared/agent-session-skill-use-item'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { MobileNativeChatItemSourceContext } from './mobile-native-chat-item-read'
import { MobileNativeChatSkillFileSheetContext } from './mobile-native-chat-skill-file-sheet-context'
import { scaledType } from './mobile-native-chat-message-styles'

export const AGENT_CHOICE_LABEL = "agent's choice"

/**
 * The row that records a skill running, whether the owner picked it or the agent chose it. Tapping
 * opens the skill's SKILL.md, read from the host that owns the chat.
 */
export function MobileNativeChatSkillUseRow({
  use,
  fontScale = 1
}: {
  use: AgentJournalSkillUseItem
  fontScale?: number
}): React.JSX.Element {
  useMobileColorScheme()
  const source = useContext(MobileNativeChatItemSourceContext)
  const renderSkillFileSheet = useContext(MobileNativeChatSkillFileSheetContext)
  const [open, setOpen] = useState(false)
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Used skill ${use.name}${use.origin === 'agent' ? `, ${AGENT_CHOICE_LABEL}` : ''}`}
        accessibilityHint="Opens the skill's SKILL.md"
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        onPress={() => setOpen(true)}
      >
        <Sparkles size={14 * fontScale} color={colors.accent} strokeWidth={2} />
        <Text style={[styles.label, scaledType(typography.bodySize, fontScale)]} numberOfLines={1}>
          Used skill <Text style={styles.name}>{use.name}</Text>
        </Text>
        {use.source ? (
          <Text style={styles.tag} numberOfLines={1}>
            {use.source.label}
          </Text>
        ) : null}
        {use.origin === 'agent' ? <Text style={styles.tag}>{AGENT_CHOICE_LABEL}</Text> : null}
        <ChevronRight size={14 * fontScale} color={colors.textMuted} strokeWidth={2} />
      </Pressable>
      {open
        ? renderSkillFileSheet?.({
            name: use.name,
            path: use.path,
            sourceLabel: use.source?.label ?? null,
            source,
            onClose: () => setOpen(false)
          })
        : null}
    </>
  )
}

const styles = themedStyleSheet(() => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 36,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.row,
    backgroundColor: colors.bgPanel
  },
  pressed: { backgroundColor: colors.bgRaised },
  label: { flexShrink: 1, color: colors.textSecondary },
  name: { color: colors.textPrimary, fontWeight: '600' },
  tag: {
    flexShrink: 0,
    overflow: 'hidden',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: radii.row,
    backgroundColor: colors.bgRaised,
    color: colors.textSecondary,
    fontSize: typography.metaSize - 1
  }
}))
