import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import { triggerError, triggerSelection } from '../platform/haptics'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { NeedsYouAnswerControls } from './NeedsYouAnswerControls'
import { NeedsYouButton } from './NeedsYouButton'
import { describeOutcome } from './NeedsYouRow'
import { itemTitle, originParts } from './needs-you-item-text'
import type { NeedsYouActionOutcome, NeedsYouAnswer } from './needs-you-operations'
import { needsYouSourceTarget, type NeedsYouSourceTarget } from './needs-you-source-target'
import { needsYouStyles as styles } from './needs-you-styles'
import type { NeedsYouItemRow } from './needs-you-view'

/**
 * The trust surface for an irreversible or scope-changing item: what it asks and why, in front of
 * a destructive button that names the action. Reject asks for a reason the source reads. Leaves
 * through `onBack` once the answer is sent.
 */
export function NeedsYouFloorDetail({
  row,
  showHost,
  onAnswer,
  onBack,
  onOpenSource,
  onAnswerFocusChange
}: {
  row: NeedsYouItemRow
  showHost: boolean
  onAnswer: (row: NeedsYouItemRow, answer: NeedsYouAnswer) => Promise<NeedsYouActionOutcome>
  onBack: () => void
  onOpenSource: (target: NeedsYouSourceTarget) => void
  onAnswerFocusChange?: (focused: boolean) => void
}) {
  useMobileColorScheme()
  const { item } = row
  const details = item.floorDetails
  const sections = [
    ['Why it asks', details?.why],
    ['Evidence', details?.evidence],
    ['What changes', details?.consequence],
    ['Recovery', details?.recovery]
  ] as const
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<ReturnType<typeof describeOutcome> | null>(null)
  const target = needsYouSourceTarget(row)
  const title = itemTitle(item)
  const origin = [...(showHost ? [row.hostLabel] : []), ...originParts(item)]

  const answer = async (reply: NeedsYouAnswer): Promise<void> => {
    setBusy(true)
    setOutcome(null)
    const result = await onAnswer(row, reply)
    setBusy(false)
    if (result.kind === 'done') {
      triggerSelection()
      onBack()
      return
    }
    triggerError()
    setOutcome(describeOutcome(result))
  }

  return (
    <View style={styles.detail} testID="needs-you-floor-detail">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="All items"
        style={styles.back}
        onPress={onBack}
      >
        <View style={styles.actions}>
          <ChevronLeft size={18} color={colors.accent} />
          <Text style={styles.textButtonLabel}>All items</Text>
        </View>
      </Pressable>
      {origin.length > 0 ? <Text style={styles.origin}>{origin.join(' › ')}</Text> : null}
      <Text style={styles.detailHeading}>{title}</Text>
      <Text style={styles.detailLabel}>What it asks</Text>
      <Text style={styles.detailText} selectable>
        {item.originalText}
      </Text>
      {item.command ? (
        <Text style={styles.command} selectable>
          {item.command}
        </Text>
      ) : null}
      {sections.map(([heading, detail]) =>
        detail ? (
          <View key={heading}>
            <Text style={styles.detailLabel}>{heading}</Text>
            <Text style={styles.detailText} selectable>
              {detail}
            </Text>
          </View>
        ) : null
      )}
      {item.context ? (
        <>
          <Text style={styles.detailLabel}>Why, and what changes</Text>
          <Text style={styles.detailText} selectable>
            {item.context}
          </Text>
        </>
      ) : null}
      <NeedsYouAnswerControls
        item={item}
        busy={busy}
        namedAffirmative
        onAnswer={(reply) => void answer(reply)}
        onFocusChange={onAnswerFocusChange}
      />
      {outcome !== null ? (
        <Text style={outcome.tone === 'error' ? styles.error : styles.message}>{outcome.text}</Text>
      ) : null}
      {target !== null ? (
        <View style={styles.actions}>
          <NeedsYouButton label="Go to source" onPress={() => onOpenSource(target)} />
        </View>
      ) : null}
    </View>
  )
}
