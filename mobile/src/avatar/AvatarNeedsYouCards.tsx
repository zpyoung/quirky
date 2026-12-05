import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { parseHoldKey } from '../../../src/shared/avatar/avatar-hold-keys'
import {
  AVATAR_UNSETTLEABLE_KINDS,
  type InboxItem,
  type InboxItemKind
} from '../../../src/shared/avatar/avatar-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../src/shared/execution-host'
import type { WorkstreamEntry } from '../fork-workstreams/use-workstreams'
import { triggerError, triggerSelection } from '../platform/haptics'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import type { RpcClient } from '../transport/rpc-client'
import { getWorktreeLabel } from '../session/worktree-label'
import { getHostContextLabel } from '../worktree/worktree-host-context-labels'
import { answerAvatarItem } from './use-avatar'

/** Each inbox item kind in plain words, shared by the cards and the rules screen. */
export const AVATAR_ITEM_KIND_LABELS: Readonly<Record<InboxItemKind, string>> = {
  'workstream-decision': 'Workstream decision',
  'workstream-escalation': 'Workstream escalation',
  'heimdall-approval': 'Watcher approval',
  'heimdall-escalation': 'Watcher escalation',
  'loop-needs-you': 'Loop',
  'loop-paused': 'Loop paused',
  'loop-cap': 'Loop at its cap',
  ask: 'Question',
  failed: 'Failed',
  finished: 'Finished',
  reopened: 'Reopened'
}

const FLOOR_LABELS = {
  'scope-change': 'changes scope',
  irreversible: "can't be undone",
  approval: 'always comes to you'
} as const

type CardOption = { id: string; label: string }

/** What a card offers in place of answer controls, or the answer controls themselves. */
type CardControls =
  | { kind: 'open-on-source'; hostLabel: string; href: string | null }
  | { kind: 'options'; options: readonly CardOption[] }
  | { kind: 'text' }

const LOOP_OPTIONS: readonly CardOption[] = [
  { id: 'resume', label: 'Resume' },
  { id: 'stop', label: 'Stop' }
]
const LOOP_CAP_OPTIONS: readonly CardOption[] = [
  { id: 'extend', label: 'Extend' },
  { id: 'stop', label: 'Stop' }
]

/** Items with you rather than the avatar; the same set `avatar.state` counts as needing you. */
export function needsYouItems(items: readonly InboxItem[]): InboxItem[] {
  return items.filter((item) => item.state !== 'held' && !item.informational)
}

function isAnsweredOnSource(item: InboxItem): boolean {
  return (
    item.hostId !== LOCAL_EXECUTION_HOST_ID &&
    AVATAR_UNSETTLEABLE_KINDS.some((kind) => kind === item.kind)
  )
}

function sourceHostLabel(hostId: string): string {
  const executionHostId = normalizeExecutionHostId(hostId)
  return executionHostId ? getHostContextLabel(executionHostId, { hostPlatform: null }) : hostId
}

function decisionOptions(
  item: InboxItem,
  workstreams: readonly WorkstreamEntry[]
): readonly CardOption[] {
  const key = parseHoldKey(item.holdKey)
  if (key?.kind !== 'workstream-decision') {
    return []
  }
  const decision = workstreams
    .find((entry) => entry.summary.id === key.workstreamId)
    ?.decisions.find((candidate) => candidate.id === key.decisionId)
  return decision ? (decision.presented?.options ?? decision.options) : []
}

function cardControls(
  item: InboxItem,
  avatarHostId: string,
  workstreams: readonly WorkstreamEntry[]
): CardControls {
  if (isAnsweredOnSource(item)) {
    const { worktreeId } = item.source
    return {
      kind: 'open-on-source',
      hostLabel: sourceHostLabel(item.hostId),
      href: worktreeId
        ? `/h/${encodeURIComponent(avatarHostId)}/session/${encodeURIComponent(worktreeId)}?executionHost=${encodeURIComponent(item.hostId)}`
        : null
    }
  }
  switch (item.kind) {
    case 'loop-needs-you':
    case 'loop-paused':
      return { kind: 'options', options: LOOP_OPTIONS }
    case 'loop-cap':
      return { kind: 'options', options: LOOP_CAP_OPTIONS }
    case 'heimdall-approval':
      return { kind: 'options', options: [{ id: 'yes', label: 'Approve' }] }
    case 'failed':
    case 'finished':
      return { kind: 'options', options: [{ id: 'ok', label: 'Got it' }] }
    case 'workstream-decision': {
      const options = decisionOptions(item, workstreams)
      return options.length > 0 ? { kind: 'options', options } : { kind: 'text' }
    }
    default:
      return { kind: 'text' }
  }
}

function cardKicker(item: InboxItem, position: number, total: number): string {
  const parts = [`${position + 1} of ${total}`]
  if (item.floor) {
    parts.push(FLOOR_LABELS[item.floor])
  } else if (item.blocked) {
    const { worktreeId } = item.source
    parts.push(worktreeId ? `blocks ${getWorktreeLabel(undefined, worktreeId)}` : 'blocks work')
  }
  return parts.join(' · ')
}

/** Where the item came from, by name where the phone knows it, then what kind of item it is. */
function cardMeta(item: InboxItem, workstreams: readonly WorkstreamEntry[]): string {
  const { workstreamId } = item.source
  const workstream = workstreamId
    ? workstreams.find((entry) => entry.summary.id === workstreamId)?.summary.name
    : undefined
  return `${workstream ?? workstreamId ?? item.source.id} · ${AVATAR_ITEM_KIND_LABELS[item.kind]}`
}

export type NeedsYouQueue = {
  /** Items with you, less the ones answered here that the host hasn't changed since. */
  waiting: readonly InboxItem[]
  markAnswered: (item: InboxItem) => void
}

/** The cards' queue, owned by the screen so it knows whether a card is showing. */
export function useNeedsYouQueue(items: readonly InboxItem[]): NeedsYouQueue {
  // Item id to the `updatedAt` it was answered at, so an item the host changes since shows again.
  const [answered, setAnswered] = useState<Readonly<Record<string, number>>>({})
  return {
    waiting: needsYouItems(items).filter((item) => answered[item.id] !== item.updatedAt),
    markAnswered: (item) => setAnswered((previous) => ({ ...previous, [item.id]: item.updatedAt }))
  }
}

/** Items waiting on you, one card at a time; an answer settles the item on the avatar's host. */
export function NeedsYouCards({
  client,
  avatarHostId,
  queue,
  workstreams,
  onAnswered,
  onOpenHref,
  onAnswerFocusChange
}: {
  client: RpcClient | null
  avatarHostId: string
  queue: NeedsYouQueue
  workstreams: readonly WorkstreamEntry[]
  onAnswered: () => void
  onOpenHref: (href: string) => void
  onAnswerFocusChange: (focused: boolean) => void
}) {
  const [index, setIndex] = useState(0)
  const { waiting } = queue
  if (waiting.length === 0) {
    return null
  }
  const position = Math.min(index, waiting.length - 1)
  const item = waiting[position]
  return (
    <NeedsYouCard
      key={item.id}
      client={client}
      item={item}
      controls={cardControls(item, avatarHostId, workstreams)}
      kicker={cardKicker(item, position, waiting.length)}
      meta={cardMeta(item, workstreams)}
      hasNext={waiting.length > 1}
      onAnswerFocusChange={onAnswerFocusChange}
      onOpenHref={onOpenHref}
      onAnswered={() => {
        queue.markAnswered(item)
        onAnswered()
      }}
      onNext={() => setIndex((position + 1) % waiting.length)}
    />
  )
}

/** One item's card; keyed by item id so its draft, busy and error state never cross items. */
function NeedsYouCard({
  client,
  item,
  controls,
  kicker,
  meta,
  hasNext,
  onAnswerFocusChange,
  onOpenHref,
  onAnswered,
  onNext
}: {
  client: RpcClient | null
  item: InboxItem
  controls: CardControls
  kicker: string
  meta: string
  hasNext: boolean
  onAnswerFocusChange: (focused: boolean) => void
  onOpenHref: (href: string) => void
  onAnswered: () => void
  onNext: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [onSourceLabel, setOnSourceLabel] = useState<string | null>(null)
  const question = item.summary ?? item.originalText

  useEffect(() => () => onAnswerFocusChange(false), [onAnswerFocusChange])

  const answer = async (reply: { optionId: string } | { text: string }): Promise<void> => {
    if (client === null || busy) {
      return
    }
    setBusy(true)
    setError(null)
    const result = await answerAvatarItem(client, { itemId: item.id, ...reply })
    setBusy(false)
    if (result.kind === 'answered') {
      triggerSelection()
      setDraft('')
      onAnswered()
      return
    }
    triggerError()
    if (result.kind === 'on-source') {
      setOnSourceLabel(sourceHostLabel(result.hostId))
      return
    }
    setError(
      result.kind === 'unavailable'
        ? 'This desktop cannot take answers from the phone.'
        : (result.message ?? 'Could not send your answer. Try again.')
    )
  }

  const shown: CardControls =
    onSourceLabel !== null
      ? { kind: 'open-on-source', hostLabel: onSourceLabel, href: null }
      : controls

  return (
    <View style={styles.card} testID="avatar-needs-you-card">
      <Text style={styles.cardKicker}>{kicker}</Text>
      <Text style={styles.question}>{question}</Text>
      <Text style={styles.context}>{meta}</Text>
      {shown.kind === 'open-on-source' ? (
        shown.href !== null ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Open on ${shown.hostLabel}`}
            style={styles.option}
            onPress={() => shown.href !== null && onOpenHref(shown.href)}
          >
            <Text style={styles.optionLabel}>{`Open on ${shown.hostLabel}`}</Text>
          </Pressable>
        ) : (
          <Text style={styles.context}>{`Open on ${shown.hostLabel} to answer.`}</Text>
        )
      ) : shown.kind === 'options' ? (
        <View style={styles.options}>
          {shown.options.map((option) => (
            <Pressable
              key={option.id}
              accessibilityRole="button"
              accessibilityLabel={option.label}
              disabled={busy || client === null}
              style={({ pressed }) => [
                styles.option,
                pressed && styles.optionPressed,
                busy && styles.optionDisabled
              ]}
              onPress={() => void answer({ optionId: option.id })}
            >
              <Text style={styles.optionLabel}>{option.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : (
        <View style={styles.textAnswer}>
          <TextInput
            accessibilityLabel="Your answer"
            style={styles.textInput}
            value={draft}
            placeholder="Your answer"
            placeholderTextColor={colors.textMuted}
            onChangeText={setDraft}
            onFocus={() => onAnswerFocusChange(true)}
            onBlur={() => onAnswerFocusChange(false)}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send answer"
            disabled={busy || client === null || draft.trim() === ''}
            style={styles.option}
            onPress={() => void answer({ text: draft.trim() })}
          >
            <Text style={styles.optionLabel}>Send</Text>
          </Pressable>
        </View>
      )}
      {error !== null ? <Text style={styles.error}>{error}</Text> : null}
      {hasNext ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Next item"
          style={styles.next}
          onPress={onNext}
        >
          <Text style={styles.nextLabel}>Next →</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: spacing.lg,
    marginVertical: spacing.md,
    padding: spacing.md,
    gap: spacing.sm,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  cardKicker: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.5
  },
  question: {
    fontSize: typography.bodySize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  context: { fontSize: typography.metaSize, color: colors.textSecondary },
  options: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm
  },
  option: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  optionPressed: { borderColor: colors.accent },
  optionDisabled: { opacity: 0.5 },
  optionLabel: { fontSize: typography.bodySize, color: colors.textPrimary },
  textAnswer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  textInput: {
    flex: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.input,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    fontSize: typography.bodySize,
    color: colors.textPrimary
  },
  error: { fontSize: typography.metaSize, color: colors.statusRed },
  next: { alignSelf: 'flex-start', paddingVertical: spacing.xs },
  nextLabel: { fontSize: typography.bodySize, color: colors.accent }
})
