import type { DebateDestination } from '../../../src/shared/rpc-contract/consult-params'
import { useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import {
  debateDecisionDraft,
  destinationTitle,
  type DebateDecisionDraft,
  type DebateDecisionDraftWords
} from '../../../src/shared/consult/consult-debate-decision-draft'
import { BottomDrawer } from '../components/BottomDrawer'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { MobileConsultActions } from './mobile-native-chat-consult-actions'
import type { ConsultItemOf } from './mobile-native-chat-consult-items'

const DRAFT_WORDS: DebateDecisionDraftWords = {
  context: ({ lead, peer, topic }) => `${lead} and ${peer} debated: ${topic}`,
  openPoints: 'Still open:'
}

const FIELDS: readonly { field: keyof DebateDecisionDraft; label: string; lines: number }[] = [
  { field: 'title', label: 'Title', lines: 1 },
  { field: 'context', label: 'Context', lines: 4 },
  { field: 'summary', label: 'Summary', lines: 6 },
  { field: 'openPoints', label: 'Open points', lines: 4 }
]

export function MobileNativeChatSaveDecisionSheet({
  destination,
  round,
  items,
  leadLabel,
  actions,
  reportError,
  onClose
}: {
  destination: DebateDestination
  round: ConsultItemOf<'debate-round'>
  /** The chat's journal as the sheet opens, which the prefill reads once. */
  items: readonly AgentJournalRenderItem[]
  leadLabel: string
  actions: MobileConsultActions
  reportError: (message: string) => void
  onClose: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  const [draft, setDraft] = useState(() =>
    debateDecisionDraft(round.body, items, leadLabel, DRAFT_WORDS)
  )
  const [saving, setSaving] = useState(false)
  const [visible, setVisible] = useState(true)
  const label = destinationTitle(destination, Intl.DateTimeFormat().resolvedOptions().locale)
  const title = draft.title.trim()
  const save = (): void => {
    setSaving(true)
    void actions
      .exportDebate(round.body.debateId, destination, { ...draft, title })
      .then((outcome) => {
        setSaving(false)
        if (outcome.status === 'accepted') {
          setVisible(false)
        } else {
          reportError(outcome.message)
        }
      })
  }
  return (
    <BottomDrawer
      visible={visible}
      onClose={() => (saving ? undefined : setVisible(false))}
      onAfterClose={onClose}
    >
      <View style={styles.header}>
        <Text style={styles.title}>{label}</Text>
        <Text style={styles.subtitle}>
          {destination.pluginKey} · {destination.projectKey}
        </Text>
      </View>
      <View style={styles.form}>
        {FIELDS.map(({ field, label, lines }) => (
          <View key={field} style={styles.field}>
            <Text style={styles.label}>{label}</Text>
            <TextInput
              testID={`save-decision-${field}`}
              accessibilityLabel={label}
              style={[styles.input, lines > 1 && { minHeight: 22 * lines }]}
              value={draft[field]}
              maxLength={field === 'title' ? 300 : 20000}
              editable={!saving}
              multiline={lines > 1}
              textAlignVertical="top"
              placeholderTextColor={colors.textMuted}
              onChangeText={(value) => setDraft({ ...draft, [field]: value })}
            />
          </View>
        ))}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ disabled: saving || title === '' }}
          disabled={saving || title === ''}
          onPress={save}
          style={[styles.save, (saving || title === '') && styles.saveDisabled]}
        >
          {saving ? (
            <ActivityIndicator size="small" color={colors.onAccent} />
          ) : (
            <Text style={styles.saveText}>{label}</Text>
          )}
        </Pressable>
      </View>
    </BottomDrawer>
  )
}

const styles = themedStyleSheet(() => ({
  header: { paddingHorizontal: spacing.xs, marginBottom: spacing.md },
  title: { fontSize: 15, fontWeight: '700', color: colors.textPrimary, lineHeight: 20 },
  subtitle: { fontSize: typography.metaSize, color: colors.textMuted, marginTop: 2 },
  form: { gap: spacing.md },
  field: { gap: spacing.xs },
  label: { fontSize: typography.metaSize, fontWeight: '600', color: colors.textSecondary },
  input: {
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel,
    borderRadius: radii.input,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    color: colors.textPrimary,
    fontSize: typography.bodySize
  },
  save: {
    marginTop: spacing.sm,
    backgroundColor: colors.accent,
    borderRadius: radii.button,
    paddingVertical: spacing.sm + 2,
    alignItems: 'center'
  },
  saveDisabled: { opacity: 0.5 },
  saveText: { color: colors.onAccent, fontSize: typography.bodySize, fontWeight: '700' }
}))
