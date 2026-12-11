import { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft, Settings } from 'lucide-react-native'
import { isStructuredAgentId } from '../../../src/shared/agent-session-provider-handle'
import { WORKSTREAM_MOBILE_MANAGEMENT_CAPABILITY } from '../../../src/shared/fork-workstreams/capability'
import type { Decision } from '../../../src/shared/fork-workstreams/workstream-decision-types'
import type { PipelineRun } from '../../../src/shared/fork-workstreams/workstream-pipeline-types'
import {
  isDecisionWaitingOnYou,
  workstreamQuestionTotal,
  workstreamSessionAsking
} from '../../../src/shared/fork-workstreams/workstream-questions'
import type { Todo } from '../../../src/shared/fork-workstreams/workstream-types'
import { MobileSegmentedControl, type MobileSegment } from '../components/MobileSegmentedControl'
import { triggerError, triggerSelection } from '../platform/haptics'
import { useSoftKeyboard } from '../platform/keyboard-occlusion'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { CloseWorkstreamSheet } from './CloseWorkstreamSheet'
import { LiaisonSummaryCard } from './LiaisonSummaryCard'
import { StageDecisionBadge, StageHandoffSheet } from './StageHandoffSheet'
import { WorkstreamStatusSummary } from './WorkstreamStatusSummary'
import { WorkstreamSettingsScreen } from './WorkstreamSettingsScreen'
import { OrchestratorSegment, WorkstreamSessionChat } from './WorkstreamSessionChat'
import { phaseOfRollup, WorkstreamStatusGlyph } from './WorkstreamListSection'
import {
  answerWorkstreamDecision,
  hostSupportsWorkstreamLiaison,
  latestStageHandoff,
  stageDecisionContext,
  useWorkstreams,
  worktreeIdOfWorkspaceKey,
  type WorkstreamEntry
} from './use-workstreams'

type DashboardSegment = 'dashboard' | 'liaison' | 'orchestrator'

function chatNotice(entry: WorkstreamEntry): string | null {
  const { liaison } = entry
  if (!entry.liaisonEnabled) {
    return 'The liaison is off for this workstream.'
  }
  if (liaison === null || liaison.agentSessionId === null) {
    return 'The liaison is starting.'
  }
  if (!isStructuredAgentId(liaison.agent)) {
    return 'This phone cannot show the liaison chat.'
  }
  return null
}

function segmentsOf(entry: WorkstreamEntry | null): readonly MobileSegment<DashboardSegment>[] {
  const questions = entry?.summary.rollup.questions
  const asking = questions ? workstreamSessionAsking(questions) : null
  return [
    { value: 'dashboard', label: 'Dashboard' },
    {
      value: 'liaison',
      label: entry !== null && !entry.liaisonEnabled ? 'Liaison · off' : 'Liaison',
      ...(asking?.liaison ? { attention: true } : {})
    },
    {
      value: 'orchestrator',
      label: 'Orchestrator',
      muted: true,
      ...(asking?.orchestrator ? { attention: true } : {})
    }
  ]
}

function needsYouCount(entry: WorkstreamEntry): number {
  const { rollup } = entry.summary
  return rollup.questions
    ? workstreamQuestionTotal(rollup.needsYou, rollup.questions)
    : rollup.needsYou + entry.decisions.filter(isDecisionWaitingOnYou).length
}

function contextLine(
  decision: Decision,
  todos: readonly Todo[],
  pipelineRun: PipelineRun | null
): string {
  const todoText = todos
    .filter((todo) => decision.refs.todoIds.includes(todo.id))
    .map((todo) => todo.text)
    .join(' · ')
  const stageContext = stageDecisionContext(decision, pipelineRun)
  if (stageContext !== null) {
    return todoText !== '' ? `${stageContext} · ${todoText}` : stageContext
  }
  if (todoText !== '') {
    return todoText
  }
  return decision.presented ? decision.question : ''
}

/** Decisions waiting on you, one card at a time; an answer settles the decision on the host. */
function DecisionCards({
  client,
  workstreamId,
  decisions,
  todos,
  pipelineRun,
  onAnswerFocusChange
}: {
  client: RpcClient | null
  workstreamId: string
  decisions: readonly Decision[]
  todos: readonly Todo[]
  pipelineRun: PipelineRun | null
  onAnswerFocusChange: (focused: boolean) => void
}) {
  useMobileColorScheme()
  // Decision id to the `updatedAt` it was answered at, so a reopen shows it again.
  const [answered, setAnswered] = useState<Readonly<Record<string, string>>>({})
  const [index, setIndex] = useState(0)
  const waiting = decisions.filter(
    (decision) => isDecisionWaitingOnYou(decision) && answered[decision.id] !== decision.updatedAt
  )
  if (waiting.length === 0) {
    return null
  }
  const position = Math.min(index, waiting.length - 1)
  const decision = waiting[position]

  return (
    <DecisionCard
      key={decision.id}
      client={client}
      workstreamId={workstreamId}
      decision={decision}
      todos={todos}
      pipelineRun={pipelineRun}
      position={position}
      total={waiting.length}
      onAnswerFocusChange={onAnswerFocusChange}
      onAnswered={() =>
        setAnswered((previous) => ({ ...previous, [decision.id]: decision.updatedAt }))
      }
      onNext={() => setIndex((position + 1) % waiting.length)}
    />
  )
}

/** One decision's card; keyed by decision id so its draft, busy and error state never cross decisions. */
function DecisionCard({
  client,
  workstreamId,
  decision,
  todos,
  pipelineRun,
  position,
  total,
  onAnswerFocusChange,
  onAnswered,
  onNext
}: {
  client: RpcClient | null
  workstreamId: string
  decision: Decision
  todos: readonly Todo[]
  pipelineRun: PipelineRun | null
  position: number
  total: number
  onAnswerFocusChange: (focused: boolean) => void
  onAnswered: () => void
  onNext: () => void
}) {
  useMobileColorScheme()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const question = decision.presented?.question ?? decision.question
  const options = decision.presented?.options ?? decision.options
  const context = contextLine(decision, todos, pipelineRun)
  useEffect(() => () => onAnswerFocusChange(false), [onAnswerFocusChange])

  const answer = async (reply: { optionId: string } | { text: string }): Promise<void> => {
    if (client === null || busy) {
      return
    }
    setBusy(true)
    setError(null)
    const result = await answerWorkstreamDecision(client, {
      id: workstreamId,
      decisionId: decision.id,
      ...reply
    })
    setBusy(false)
    if (result.kind === 'answered') {
      triggerSelection()
      setDraft('')
      onAnswered()
      return
    }
    triggerError()
    setError(
      result.kind === 'unavailable'
        ? 'This desktop cannot take answers from the phone.'
        : 'Could not send your answer. Try again.'
    )
  }

  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <Text style={styles.cardKicker}>{`${position + 1} of ${total}`}</Text>
        <StageDecisionBadge decision={decision} />
      </View>
      <Text style={styles.question}>{question}</Text>
      {context !== '' ? <Text style={styles.context}>{context}</Text> : null}
      {options.length > 0 ? (
        <View style={styles.options}>
          {options.map((option) => (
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
      {total > 1 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Next decision"
          style={styles.next}
          onPress={onNext}
        >
          <Text style={styles.nextLabel}>Next →</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

/**
 * The phone's condensed view of a workstream, in three segments: the Dashboard (the liaison's
 * summary, what needs you, the decisions waiting on you one at a time), the liaison chat, and the
 * orchestrator chat. A host without the liaison shows a notice, and its list rows never open this
 * screen.
 */
export function WorkstreamDashboardScreen({
  client,
  connState,
  hostId,
  hostCapabilities,
  workstreamId,
  title,
  onBack
}: {
  client: RpcClient | null
  connState: ConnectionState
  hostId: string
  hostCapabilities: readonly string[]
  workstreamId: string
  title: string
  onBack: () => void
}) {
  useMobileColorScheme()
  const insets = useSafeAreaInsets()
  const keyboard = useSoftKeyboard()
  const [answerFocused, setAnswerFocused] = useState(false)
  const [segment, setSegment] = useState<DashboardSegment>('dashboard')
  const [handoffOpen, setHandoffOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [closeOpen, setCloseOpen] = useState(false)
  const entries = useWorkstreams({ client, connState, hostCapabilities })
  const entry = entries.find(({ summary }) => summary.id === workstreamId) ?? null
  const capable = hostSupportsWorkstreamLiaison(hostCapabilities)
  const canManage = hostCapabilities.includes(WORKSTREAM_MOBILE_MANAGEMENT_CAPABILITY)
  const connected = connState === 'connected'
  const needsYou = entry === null ? 0 : needsYouCount(entry)
  const notice = entry === null ? null : chatNotice(entry)
  const pipelineRun =
    entry !== null && entry.pipelinesCapable === true ? (entry.pipelineRun ?? null) : null
  const handoff = pipelineRun !== null ? latestStageHandoff(pipelineRun) : null
  const answerOwnsKeyboard = keyboard.visible && answerFocused
  const decisionAreaStyle = answerOwnsKeyboard
    ? [styles.decisionAreaFocused, { paddingBottom: keyboard.height }]
    : keyboard.visible
      ? styles.hidden
      : styles.decisionArea

  return (
    <View style={[styles.container, { paddingTop: insets.top + spacing.sm }]}>
      <View style={styles.topRow}>
        <Pressable
          style={styles.backButton}
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={settingsOpen ? () => setSettingsOpen(false) : onBack}
        >
          <ChevronLeft size={22} color={colors.textSecondary} />
        </Pressable>
        {!settingsOpen && entry ? (
          <WorkstreamStatusGlyph phase={phaseOfRollup(entry.summary.rollup)} />
        ) : null}
        <Text style={styles.heading} numberOfLines={1}>
          {settingsOpen ? 'Workstream settings' : (entry?.summary.name ?? title)}
        </Text>
        {!settingsOpen && needsYou > 0 ? (
          <View style={styles.chip}>
            <Text style={styles.chipLabel}>{`${needsYou} need you`}</Text>
          </View>
        ) : null}
        {!settingsOpen && canManage && entry && client ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Workstream settings"
            style={styles.backButton}
            onPress={() => setSettingsOpen(true)}
          >
            <Settings size={20} color={colors.textSecondary} />
          </Pressable>
        ) : null}
      </View>
      {settingsOpen && client && canManage ? (
        <WorkstreamSettingsScreen
          key={`${hostId}:${workstreamId}`}
          client={client}
          id={workstreamId}
          connected={connected}
          onOpenClose={() => setCloseOpen(true)}
        />
      ) : !capable ? (
        <View style={styles.centered}>
          <Text style={styles.notice}>This desktop does not support the workstream dashboard.</Text>
        </View>
      ) : entry === null ? (
        <View style={styles.centered}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
        </View>
      ) : (
        <>
          <MobileSegmentedControl
            segments={segmentsOf(entry)}
            selected={segment}
            onSelect={setSegment}
            testIDPrefix="workstream-segment-"
            fill
            style={styles.segments}
          />
          {segment === 'dashboard' ? (
            <>
              <ScrollView style={decisionAreaStyle} keyboardShouldPersistTaps="handled">
                <LiaisonSummaryCard client={client} entry={entry} />
                <WorkstreamStatusSummary
                  entry={entry}
                  needsYou={needsYou}
                  pipelineRun={pipelineRun}
                  handoff={handoff}
                  onOpenHandoff={() => setHandoffOpen(true)}
                />
                <DecisionCards
                  client={client}
                  workstreamId={entry.summary.id}
                  decisions={entry.decisions}
                  todos={entry.todos}
                  pipelineRun={pipelineRun}
                  onAnswerFocusChange={setAnswerFocused}
                />
              </ScrollView>
              <View style={answerOwnsKeyboard ? styles.hidden : styles.askArea}>
                {notice !== null ? (
                  <Text style={styles.notice}>{notice}</Text>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Ask the liaison"
                    style={styles.askComposer}
                    onPress={() => setSegment('liaison')}
                  >
                    <Text style={styles.askPlaceholder}>Ask the liaison…</Text>
                  </Pressable>
                )}
              </View>
            </>
          ) : segment === 'liaison' ? (
            <View style={styles.chat}>
              {notice !== null ||
              entry.liaison === null ||
              entry.liaison.agentSessionId === null ? (
                <View style={styles.centered}>
                  <Text style={styles.notice}>{notice ?? 'The liaison is starting.'}</Text>
                </View>
              ) : (
                <WorkstreamSessionChat
                  client={client}
                  connState={connState}
                  hostId={hostId}
                  hostCapabilities={hostCapabilities}
                  worktreeId={worktreeIdOfWorkspaceKey(entry.summary.home.workspaceKey)}
                  role="liaison"
                  sessionId={entry.liaison.agentSessionId}
                  agent={entry.liaison.agent}
                  keyboardInset={keyboard.height}
                />
              )}
            </View>
          ) : (
            <OrchestratorSegment
              client={client}
              connState={connState}
              hostId={hostId}
              hostCapabilities={hostCapabilities}
              entry={entry}
              keyboardInset={keyboard.height}
            />
          )}
          {handoff !== null ? (
            <StageHandoffSheet
              visible={handoffOpen}
              stageName={handoff.stageName}
              handoffNote={handoff.handoffNote}
              onClose={() => setHandoffOpen(false)}
            />
          ) : null}
        </>
      )}
      {closeOpen && client && canManage ? (
        <CloseWorkstreamSheet
          key={`${hostId}:${workstreamId}`}
          client={client}
          id={workstreamId}
          title={entry?.summary.name ?? title}
          connected={connected}
          onDismiss={() => setCloseOpen(false)}
          onClosed={onBack}
        />
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  container: { flex: 1, backgroundColor: colors.bgBase },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md
  },
  backButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center'
  },
  heading: {
    flex: 1,
    fontSize: typography.titleSize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  chip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.composer,
    borderWidth: 1,
    borderColor: colors.statusAmber
  },
  chipLabel: {
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.statusAmber
  },
  card: {
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    padding: spacing.md,
    gap: spacing.sm,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm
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
  nextLabel: { fontSize: typography.bodySize, color: colors.accent },
  hidden: { display: 'none' },
  decisionArea: { flex: 1 },
  decisionAreaFocused: { flex: 1 },
  chat: { flex: 1 },
  segments: { marginHorizontal: spacing.lg, marginBottom: spacing.md },
  askArea: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  askComposer: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: radii.input,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  askPlaceholder: { fontSize: typography.bodySize, color: colors.textMuted },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg
  },
  notice: {
    fontSize: typography.bodySize,
    color: colors.textSecondary,
    textAlign: 'center'
  }
}))
