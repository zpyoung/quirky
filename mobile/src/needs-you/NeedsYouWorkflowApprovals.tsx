import { useState } from 'react'
import { Text, View, type LayoutChangeEvent } from 'react-native'
import { ConfirmModal } from '../components/ConfirmModal'
import { triggerError, triggerSelection } from '../platform/haptics'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { NeedsYouButton } from './NeedsYouButton'
import { describeOutcome } from './NeedsYouRow'
import { itemTitle, originParts, waitLabel } from './needs-you-item-text'
import type { NeedsYouActionOutcome, NeedsYouAnswer } from './needs-you-operations'
import { needsYouStyles as styles } from './needs-you-styles'
import type { NeedsYouItemRow } from './needs-you-view'

const ISSUE_ID = /\b[A-Z][A-Z0-9]*-\d+\b/
const APPROVED_TEXT = 'Already approved'
const CHANGED_TEXT = 'This changed. Review the new one.'
const DISMISSING_ANSWER = /^(reject|dismiss|deny|no|stop)\b/i

function issueIdOf(row: NeedsYouItemRow): string | null {
  const { item } = row
  const candidates = [
    item.origin?.workstreamLabel,
    item.origin?.workspaceLabel,
    item.origin?.agentLabel,
    item.title,
    item.originalText
  ]
  for (const candidate of candidates) {
    const match = candidate ? ISSUE_ID.exec(candidate) : null
    if (match) {
      return match[0]
    }
  }
  return null
}

function whereOf(row: NeedsYouItemRow): string[] {
  const parts = [row.item.origin?.projectLabel ?? null, issueIdOf(row)].filter(
    (part): part is string => part !== null && part !== ''
  )
  return parts.length > 0 ? parts : originParts(row.item)
}

/**
 * The text for an answer that lost. A resolution that someone approved reads "Already approved"
 * (SC-18); an item the source withdrew or replaced, or one with no resolution to inspect, means
 * the plan changed and the replacement card is waiting (SC-49). Someone dismissing it first falls
 * back to the generic who-answered sentence, since saying "approved" would be false.
 */
function lostAnswerText(outcome: Extract<NeedsYouActionOutcome, { kind: 'already-resolved' }>) {
  const resolution = outcome.item?.resolution
  if (!resolution || resolution.by === 'source' || resolution.reason === 'withdrawn') {
    return CHANGED_TEXT
  }
  if (resolution.answerLabel && DISMISSING_ANSWER.test(resolution.answerLabel)) {
    return describeOutcome(outcome).text
  }
  return APPROVED_TEXT
}

function describeWorkflowOutcome(outcome: NeedsYouActionOutcome): {
  tone: 'message' | 'error'
  text: string
} {
  return outcome.kind === 'already-resolved'
    ? { tone: 'message', text: lostAnswerText(outcome) }
    : describeOutcome(outcome)
}

function WorkflowApprovalCard({
  row,
  now,
  showHost,
  focused,
  onAnswer,
  onLayoutY
}: {
  row: NeedsYouItemRow
  now: number
  showHost: boolean
  focused: boolean
  onAnswer: (row: NeedsYouItemRow, answer: NeedsYouAnswer) => Promise<NeedsYouActionOutcome>
  onLayoutY: (y: number) => void
}) {
  useMobileColorScheme()
  const { item } = row
  const [busy, setBusy] = useState(false)
  const [confirmingDismiss, setConfirmingDismiss] = useState(false)
  const [outcome, setOutcome] = useState<{ tone: 'message' | 'error'; text: string } | null>(null)
  const where = whereOf(row)

  const send = async (answer: NeedsYouAnswer): Promise<void> => {
    setBusy(true)
    setOutcome(null)
    const result = await onAnswer(row, answer)
    setBusy(false)
    if (result.kind === 'done') {
      triggerSelection()
    } else {
      triggerError()
    }
    setOutcome(describeWorkflowOutcome(result))
  }

  return (
    <View
      testID="needs-you-workflow-approval"
      style={[styles.strip, focused && styles.stripFocused]}
      onLayout={(event: LayoutChangeEvent) => onLayoutY(event.nativeEvent.layout.y)}
    >
      <Text style={styles.wait}>{waitLabel(item.waitStartAt, now)}</Text>
      <View style={styles.stripBody}>
        <View style={styles.originRow}>
          {showHost ? (
            <View style={styles.hostChip}>
              <Text style={styles.hostChipLabel}>{row.hostLabel}</Text>
            </View>
          ) : null}
          {where.length > 0 ? <Text style={styles.origin}>{where.join(' › ')}</Text> : null}
        </View>
        <Text style={styles.title}>{itemTitle(item)}</Text>
        <View style={styles.actions}>
          <NeedsYouButton
            testID="needs-you-workflow-approve"
            label="Approve"
            tone="primary"
            disabled={busy}
            onPress={() => void send({ optionId: 'approve' })}
          />
          <NeedsYouButton
            testID="needs-you-workflow-dismiss"
            label="Dismiss"
            disabled={busy}
            onPress={() => setConfirmingDismiss(true)}
          />
        </View>
        {outcome !== null ? (
          <Text style={outcome.tone === 'error' ? styles.error : styles.message}>
            {outcome.text}
          </Text>
        ) : null}
      </View>
      <ConfirmModal
        visible={confirmingDismiss}
        title="Dismiss this approval?"
        message="The workflow will not start this work."
        confirmLabel="Yes, dismiss"
        destructive
        onConfirm={() => void send({ optionId: 'reject' })}
        onCancel={() => setConfirmingDismiss(false)}
      />
    </View>
  )
}

/**
 * Issue-workflow approvals, above Waiting on you: the plan each run is waiting on, with Approve
 * and a confirmed Dismiss. Renders nothing while there are none.
 */
export function NeedsYouWorkflowApprovals({
  rows,
  now,
  showHost,
  focusKey,
  onAnswer,
  onLayoutY
}: {
  rows: readonly NeedsYouItemRow[]
  now: number
  showHost: boolean
  focusKey: string | null
  onAnswer: (row: NeedsYouItemRow, answer: NeedsYouAnswer) => Promise<NeedsYouActionOutcome>
  onLayoutY: (key: string, y: number) => void
}) {
  if (rows.length === 0) {
    return null
  }
  return (
    <>
      <View style={styles.sectionHeader} testID="needs-you-workflow-approvals">
        <Text style={styles.sectionTitle}>Workflow approvals</Text>
        <Text style={styles.sectionCount}>{rows.length}</Text>
      </View>
      {rows.map((row) => (
        <WorkflowApprovalCard
          key={row.key}
          row={row}
          now={now}
          showHost={showHost}
          focused={row.key === focusKey}
          onAnswer={onAnswer}
          onLayoutY={(y) => onLayoutY(row.key, y)}
        />
      ))}
    </>
  )
}
