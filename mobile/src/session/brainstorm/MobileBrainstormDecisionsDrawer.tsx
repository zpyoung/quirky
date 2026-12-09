import { useState } from 'react'
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import { X } from 'lucide-react-native'
import type { Decision } from '../../../../src/shared/agent-session-brainstorm/brainstorm-journal-items'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { colors, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import {
  BrainstormActionRow,
  BrainstormButton,
  BrainstormTextField,
  brainstormStyles
} from './MobileBrainstormControls'
import type { MobileBrainstormActions } from './mobile-brainstorm-operations'
import { useMobileBrainstormSubmission } from './use-mobile-brainstorm-submission'

const SHEET_MAX_HEIGHT_RATIO = 0.7

const STATUS_LABELS: Record<Decision['status'], string> = {
  confirmed: 'Confirmed',
  assumed: 'Assumed',
  open: 'Open'
}

type Props = {
  visible: boolean
  decisions: readonly Decision[]
  actions: MobileBrainstormActions | null
  onClose: () => void
}

/**
 * What the brainstorm has settled so far. Change asks the host to revise a decision; the agent
 * answers with a confirmation card in the chat, so nothing changes here until it is confirmed.
 * Built on the RN Modal because the chat view's module graph must not reach reanimated.
 */
export function MobileBrainstormDecisionsDrawer({
  visible,
  decisions,
  actions,
  onClose
}: Props): React.JSX.Element {
  useMobileColorScheme()
  const insets = useWindowSafeAreaInsets()
  const { height: windowHeight } = useWindowDimensions()
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.anchor}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessibilityLabel="Dismiss decisions"
          accessibilityRole="button"
        />
        <View
          style={[
            styles.sheet,
            {
              maxHeight: windowHeight * SHEET_MAX_HEIGHT_RATIO,
              paddingBottom: insets.bottom,
              paddingLeft: insets.left,
              paddingRight: insets.right
            }
          ]}
        >
          <View style={styles.header}>
            <Text style={styles.title}>Decisions</Text>
            <Pressable
              onPress={onClose}
              hitSlop={12}
              accessibilityLabel="Close"
              accessibilityRole="button"
              style={styles.close}
            >
              <X size={20} color={colors.textSecondary} />
            </Pressable>
          </View>
          {decisions.length === 0 ? (
            <Text style={[brainstormStyles.muted, styles.body]}>Nothing decided yet.</Text>
          ) : (
            <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
              {decisions.map((decision) => (
                <DecisionRow
                  key={decision.id}
                  decision={decision}
                  actions={actions}
                  onRequested={onClose}
                />
              ))}
            </ScrollView>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

function DecisionRow({
  decision,
  actions,
  onRequested
}: {
  decision: Decision
  actions: MobileBrainstormActions | null
  onRequested: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  const [editing, setEditing] = useState(false)
  const [to, setTo] = useState('')
  const [note, setNote] = useState('')
  const { busy, error, run } = useMobileBrainstormSubmission()
  const disabled = busy || actions === null

  const request = () => {
    const target = to.trim()
    const reason = note.trim()
    if (!actions || (target === '' && reason === '')) {
      return
    }
    void run(async () => {
      const result = await actions.change(decision.id, target || undefined, reason || undefined)
      if (result.ok) {
        setEditing(false)
        onRequested()
      }
      return result
    })
  }

  return (
    <View style={styles.row}>
      <View style={styles.rowHead}>
        <View style={styles.rowText}>
          <Text
            style={brainstormStyles.eyebrow}
          >{`${decision.area}  ·  ${STATUS_LABELS[decision.status]}`}</Text>
          <Text style={brainstormStyles.heading}>{decision.label}</Text>
          <Text style={brainstormStyles.muted}>{decision.value}</Text>
        </View>
        {editing ? null : (
          <BrainstormButton label="Change" onPress={() => setEditing(true)} disabled={disabled} />
        )}
      </View>
      {editing ? (
        <View>
          <BrainstormTextField
            value={to}
            onChangeText={setTo}
            placeholder="New value"
            disabled={disabled}
          />
          <BrainstormTextField
            value={note}
            onChangeText={setNote}
            placeholder="Why (optional)"
            disabled={disabled}
          />
          <BrainstormActionRow error={error}>
            <BrainstormButton label="Cancel" onPress={() => setEditing(false)} disabled={busy} />
            <BrainstormButton label="Ask to change" onPress={request} disabled={disabled} primary />
          </BrainstormActionRow>
        </View>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  anchor: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.5)' },
  sheet: {
    backgroundColor: colors.bgBase,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    overflow: 'hidden'
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  title: { color: colors.textPrimary, fontSize: typography.titleSize, fontWeight: '700' },
  close: { padding: spacing.xs },
  body: { padding: spacing.lg },
  row: {
    padding: spacing.sm,
    marginBottom: spacing.sm,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    gap: spacing.xs
  },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowText: { flex: 1, gap: 2 }
}))
