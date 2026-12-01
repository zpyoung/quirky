import { useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import type { Decision } from '../../../../src/shared/agent-session-brainstorm/brainstorm-journal-items'
import { BottomDrawer } from '../../components/BottomDrawer'
import { colors, radii, spacing, typography } from '../../theme/mobile-theme'
import {
  BrainstormActionRow,
  BrainstormButton,
  BrainstormTextField,
  brainstormStyles
} from './MobileBrainstormControls'
import type { MobileBrainstormActions } from './mobile-brainstorm-operations'
import { useMobileBrainstormSubmission } from './use-mobile-brainstorm-submission'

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
 */
export function MobileBrainstormDecisionsDrawer({
  visible,
  decisions,
  actions,
  onClose
}: Props): React.JSX.Element {
  return (
    <BottomDrawer visible={visible} onClose={onClose} contentScrollable>
      <Text style={styles.title}>Decisions</Text>
      {decisions.length === 0 ? (
        <Text style={brainstormStyles.muted}>Nothing decided yet.</Text>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled">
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
    </BottomDrawer>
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

const styles = StyleSheet.create({
  title: {
    color: colors.textPrimary,
    fontSize: typography.titleSize,
    fontWeight: '700',
    marginBottom: spacing.sm
  },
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
})
