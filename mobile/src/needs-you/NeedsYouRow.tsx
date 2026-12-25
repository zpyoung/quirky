import { useState } from 'react'
import { Pressable, Text, View, type LayoutChangeEvent } from 'react-native'
import {
  isPluginApprovalSource,
  PLUGIN_CONSENT_SOURCE_KIND
} from '../../../src/shared/avatar/avatar-hold-keys'
import type { InboxItem, InboxItemKind } from '../../../src/shared/avatar/avatar-types'
import { acceptsTerminalReply } from '../../../src/shared/needs-you/needs-you-types'
import { triggerError, triggerSelection } from '../platform/haptics'
import { NeedsYouAnswerControls } from './NeedsYouAnswerControls'
import { NeedsYouButton } from './NeedsYouButton'
import {
  deliveryNote,
  itemTitle,
  originParts,
  pickupNote,
  resolutionSummary,
  waitLabel
} from './needs-you-item-text'
import type { NeedsYouActionOutcome, NeedsYouAnswer } from './needs-you-operations'
import { needsYouSourceTarget, type NeedsYouSourceTarget } from './needs-you-source-target'
import { needsYouStyles as styles } from './needs-you-styles'
import type { NeedsYouItemRow } from './needs-you-view'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

const CANCEL_LABELS: Partial<Record<InboxItemKind, string>> = {
  ask: 'Cancel the question',
  approval: 'Cancel the question',
  'workstream-escalation': 'Cancel the question',
  'loop-needs-you': 'Stop loop',
  'loop-paused': 'Stop loop',
  'loop-cap': 'Stop loop',
  permission: 'Stop agent',
  'chat-prompt': 'Stop chat'
}

const FLOOR_BADGES = {
  irreversible: 'Irreversible',
  'scope-change': 'Changes scope',
  approval: 'Always comes to you'
} as const

/** Irreversible and scope-changing items show their reasons before any control. */
export function needsFloorReview(
  item: Pick<InboxItem, 'floor'> & { answerShape: string }
): boolean {
  return (
    (item.floor === 'irreversible' || item.floor === 'scope-change') && item.answerShape !== 'none'
  )
}

function sourceLabel(kind: InboxItemKind): string {
  if (kind === 'permission') {
    return 'Go to terminal'
  }
  return kind === 'chat-prompt' ? 'Open chat' : 'Go to source'
}

/** What a row says about an answer or cancel, in place of its controls' own result. */
export function describeOutcome(outcome: NeedsYouActionOutcome): {
  tone: 'message' | 'error'
  text: string
} {
  switch (outcome.kind) {
    case 'done':
      return { tone: 'message', text: deliveryNote(outcome.item) ?? 'Sent.' }
    case 'already-resolved':
      return { tone: 'message', text: resolutionSummary(outcome.item?.resolution) }
    case 'on-source':
      return { tone: 'error', text: 'Answer this on the host it came from.' }
    case 'unavailable':
      return { tone: 'error', text: 'This host cannot take answers from the phone.' }
    case 'failed':
      return { tone: 'error', text: outcome.message }
  }
}

/**
 * One blocking item: wait time first, its origin, what it asks, then the controls its answer shape
 * calls for. Irreversible items offer only Review before deciding; terminal permission prompts show
 * the command and Go to terminal. A held item carries an "Avatar is on it" tag above the same
 * controls, since it stays answerable by you, and one that just ended says who answered it.
 */
export function NeedsYouRow({
  row,
  now,
  showHost,
  focused,
  held = false,
  onAnswer,
  onCancel,
  onReview,
  onOpenSource,
  onLayoutY,
  onAnswerFocusChange
}: {
  row: NeedsYouItemRow
  now: number
  showHost: boolean
  focused: boolean
  held?: boolean
  onAnswer: (row: NeedsYouItemRow, answer: NeedsYouAnswer) => Promise<NeedsYouActionOutcome>
  onCancel: (row: NeedsYouItemRow) => Promise<NeedsYouActionOutcome>
  onReview: (row: NeedsYouItemRow) => void
  onOpenSource: (target: NeedsYouSourceTarget) => void
  onLayoutY: (y: number) => void
  onAnswerFocusChange?: (focused: boolean) => void
}) {
  useMobileColorScheme()
  const { item } = row
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<{ tone: 'message' | 'error'; text: string } | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmingCancel, setConfirmingCancel] = useState(false)
  const target = needsYouSourceTarget(row)
  const consentReview = item.source.kind === PLUGIN_CONSENT_SOURCE_KIND
  const cancelLabel =
    isPluginApprovalSource(item.source.kind) || consentReview ? undefined : CANCEL_LABELS[item.kind]

  const run = async (action: Promise<NeedsYouActionOutcome>): Promise<void> => {
    setBusy(true)
    setOutcome(null)
    const result = await action
    setBusy(false)
    setConfirmingCancel(false)
    if (result.kind === 'done') {
      triggerSelection()
      setMenuOpen(false)
    } else {
      triggerError()
    }
    setOutcome(describeOutcome(result))
  }

  const onLayout = (event: LayoutChangeEvent): void => onLayoutY(event.nativeEvent.layout.y)
  const origin = originParts(item)
  const pickup = pickupNote(item)

  return (
    <View
      testID="needs-you-row"
      style={[
        styles.strip,
        focused && styles.stripFocused,
        row.ended && styles.stripEnded,
        held && styles.stripEnded
      ]}
      onLayout={onLayout}
    >
      <Text style={styles.wait}>{row.ended || held ? '' : waitLabel(item.waitStartAt, now)}</Text>
      <View style={styles.stripBody}>
        <View style={styles.originRow}>
          {showHost ? (
            <View style={styles.hostChip}>
              <Text style={styles.hostChipLabel}>{row.hostLabel}</Text>
            </View>
          ) : null}
          {origin.length > 0 ? <Text style={styles.origin}>{origin.join(' › ')}</Text> : null}
        </View>
        <Text style={styles.title}>{itemTitle(item)}</Text>
        {item.command ? (
          <Text style={styles.command} selectable>
            {item.command}
          </Text>
        ) : null}
        {(item.kind === 'chat-prompt' ||
          item.kind === 'workstream-decision' ||
          consentReview ||
          acceptsTerminalReply(item) ||
          (item.kind === 'ci-failing' && item.blocked)) &&
        item.context &&
        !row.ended ? (
          <Text style={styles.detailText} selectable>
            {item.context}
          </Text>
        ) : null}
        {item.review && item.context && !row.ended ? (
          <Text style={styles.command} selectable>
            {item.context}
          </Text>
        ) : null}
        {row.ended ? (
          <>
            <Text style={styles.message}>{resolutionSummary(item.resolution)}</Text>
            {pickup !== null ? <Text style={styles.message}>{pickup}</Text> : null}
          </>
        ) : (
          <>
            {held ? <Text style={styles.heldTag}>Avatar is on it</Text> : null}
            {item.floor !== null && needsFloorReview(item) ? (
              <View style={styles.actions}>
                <View style={styles.badge}>
                  <Text style={styles.badgeLabel}>{FLOOR_BADGES[item.floor]}</Text>
                </View>
                <NeedsYouButton label="Review before deciding" onPress={() => onReview(row)} />
              </View>
            ) : item.answerShape === 'none' ? (
              <>
                {target !== null ? (
                  <View style={styles.actions}>
                    <NeedsYouButton
                      label={sourceLabel(item.kind)}
                      onPress={() => onOpenSource(target)}
                    />
                  </View>
                ) : null}
                {acceptsTerminalReply(item) ? (
                  <NeedsYouAnswerControls
                    item={item}
                    busy={busy}
                    onAnswer={(answer) => void run(onAnswer(row, answer))}
                    onFocusChange={onAnswerFocusChange}
                  />
                ) : null}
              </>
            ) : (
              <NeedsYouAnswerControls
                item={item}
                busy={busy}
                onAnswer={(answer) => void run(onAnswer(row, answer))}
                onFocusChange={onAnswerFocusChange}
              />
            )}
            {outcome !== null ? (
              <Text style={outcome.tone === 'error' ? styles.error : styles.message}>
                {outcome.text}
              </Text>
            ) : null}
            {cancelLabel !== undefined || (target !== null && item.answerShape !== 'none') ? (
              <View style={styles.actions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="More actions"
                  accessibilityState={{ expanded: menuOpen }}
                  style={styles.textButton}
                  onPress={() => {
                    setMenuOpen(!menuOpen)
                    setConfirmingCancel(false)
                  }}
                >
                  <Text style={styles.textButtonLabel}>{menuOpen ? 'Less' : 'More'}</Text>
                </Pressable>
                {menuOpen && target !== null && item.answerShape !== 'none' ? (
                  <NeedsYouButton label="Go to source" onPress={() => onOpenSource(target)} />
                ) : null}
                {menuOpen && cancelLabel !== undefined ? (
                  confirmingCancel ? (
                    <>
                      <NeedsYouButton
                        label={`Yes, ${cancelLabel.toLowerCase()}`}
                        tone="destructive"
                        disabled={busy}
                        onPress={() => void run(onCancel(row))}
                      />
                      <NeedsYouButton
                        label="Keep waiting"
                        onPress={() => setConfirmingCancel(false)}
                      />
                    </>
                  ) : (
                    <NeedsYouButton label={cancelLabel} onPress={() => setConfirmingCancel(true)} />
                  )
                ) : null}
              </View>
            ) : null}
          </>
        )}
      </View>
    </View>
  )
}
