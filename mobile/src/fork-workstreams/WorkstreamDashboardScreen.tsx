import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { isStructuredAgentId } from '../../../src/shared/agent-session-provider-handle'
import type { Decision } from '../../../src/shared/fork-workstreams/workstream-decision-types'
import type { Todo } from '../../../src/shared/fork-workstreams/workstream-types'
import { triggerError, triggerSelection } from '../platform/haptics'
import { useSoftKeyboard } from '../platform/keyboard-occlusion'
import type { MobileNativeChatTab } from '../session/mobile-native-chat-eligibility'
import { mobileNativeChatScopeKey } from '../session/mobile-native-chat-scope-key'
import { structuredAgentSessionHostSupport } from '../session/mobile-structured-agent-session-host-support'
import { MobileNativeChatOverlay } from '../session/MobileNativeChatOverlay'
import { useMobileNativeChatController } from '../session/use-mobile-native-chat-controller'
import { useMobileNativeChatFileAttachments } from '../session/use-mobile-native-chat-file-attachments'
import { useMobileNativeChatImageAttachments } from '../session/use-mobile-native-chat-image-attachments'
import { useMobileNativeChatSendError } from '../session/use-mobile-native-chat-send-error'
import { useMobileNativeChatStructuredComposer } from '../session/use-mobile-native-chat-structured-composer'
import { useMobileSendCompletionGeneration } from '../session/use-mobile-send-completion-generation'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { phaseOfRollup, WorkstreamStatusGlyph } from './WorkstreamListSection'
import {
  answerWorkstreamDecision,
  hostSupportsWorkstreamLiaison,
  useWorkstreams,
  worktreeIdOfWorkspaceKey,
  type WorkstreamEntry
} from './use-workstreams'

const ignoreToast = (): void => {}
const ignoreBlur = (): void => {}
const ignoreFileOpen = (): void => {}
const noConnectionId = async (): Promise<string | null> => null

/** A batched decision is the liaison's to hold until its batch is sent; an unbatched one is answerable at once. */
function isWaitingOnYou(decision: Decision): boolean {
  return (
    decision.state === 'waiting-on-you' &&
    !decision.retired &&
    (decision.batchId === null || decision.sentAt !== null)
  )
}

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

function needsYouCount(entry: WorkstreamEntry): number {
  return entry.summary.rollup.needsYou + entry.decisions.filter(isWaitingOnYou).length
}

function StatusSummary({ entry }: { entry: WorkstreamEntry }) {
  const { rollup } = entry.summary
  const needsYou = needsYouCount(entry)
  const todosDone = entry.todos.filter((todo) => todo.state === 'done').length
  const tiles = [
    { label: 'need you', value: `${needsYou}`, needsYou: needsYou > 0 },
    { label: 'working', value: `${rollup.working}`, needsYou: false },
    { label: 'todos done', value: `${todosDone} / ${entry.todos.length}`, needsYou: false }
  ]
  return (
    <View style={styles.strip}>
      {tiles.map((tile) => (
        <View key={tile.label} style={styles.tile}>
          <Text style={[styles.tileValue, tile.needsYou && styles.needsYou]}>{tile.value}</Text>
          <Text style={styles.tileLabel}>{tile.label}</Text>
        </View>
      ))}
    </View>
  )
}

function contextLine(decision: Decision, todos: readonly Todo[]): string {
  const todoText = todos
    .filter((todo) => decision.refs.todoIds.includes(todo.id))
    .map((todo) => todo.text)
    .join(' · ')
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
  onAnswerFocusChange
}: {
  client: RpcClient | null
  workstreamId: string
  decisions: readonly Decision[]
  todos: readonly Todo[]
  onAnswerFocusChange: (focused: boolean) => void
}) {
  // Decision id to the `updatedAt` it was answered at, so a reopen shows it again.
  const [answered, setAnswered] = useState<Readonly<Record<string, string>>>({})
  const [index, setIndex] = useState(0)
  const waiting = decisions.filter(
    (decision) => isWaitingOnYou(decision) && answered[decision.id] !== decision.updatedAt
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
  position: number
  total: number
  onAnswerFocusChange: (focused: boolean) => void
  onAnswered: () => void
  onNext: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const question = decision.presented?.question ?? decision.question
  const options = decision.presented?.options ?? decision.options
  const context = contextLine(decision, todos)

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
      <Text style={styles.cardKicker}>{`${position + 1} of ${total}`}</Text>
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
 * The liaison's chat on the session's own data hooks, with the composer of a structured chat. The
 * workstream home's worktree scopes its drafts and file search; it has no terminal, so the
 * terminal-only inputs are inert.
 */
function LiaisonChat({
  client,
  connState,
  hostId,
  hostCapabilities,
  worktreeId,
  sessionId,
  agent,
  keyboardInset
}: {
  client: RpcClient | null
  connState: ConnectionState
  hostId: string
  hostCapabilities: readonly string[]
  worktreeId: string
  sessionId: string
  agent: string
  keyboardInset: number
}) {
  const tabId = `liaison:${sessionId}`
  const scopeKey = mobileNativeChatScopeKey(hostId, worktreeId, tabId)
  const tab = useMemo<MobileNativeChatTab>(
    () => ({ type: 'agent-session', sessionId, agent }),
    [sessionId, agent]
  )
  const agentSessionHostSupport = useMemo(
    () => structuredAgentSessionHostSupport(hostCapabilities),
    [hostCapabilities]
  )
  const activeHandleRef = useRef<string | null>(null)
  const deviceTokenRef = useRef<string | null>(null)
  const sendError = useMobileNativeChatSendError({ scopeKey, showToast: ignoreToast })
  const controller = useMobileNativeChatController({
    client,
    hostId,
    worktreeId,
    activeSessionTab: tab,
    activeSessionTabId: tabId,
    activeHandleRef,
    deviceTokenRef,
    nativeChatTranscriptIsLocalReadable: false,
    nativeChatInputLeaseReady: false,
    connState,
    agentSessionHostSupport,
    onSendError: sendError.show,
    onSendResolved: sendError.clear
  })
  sendError.bannerMountedRef.current = true
  sendError.keepWhile(controller.nativeChatCommandRefusalCauses)
  const connected = connState === 'connected'
  const files = useMobileNativeChatFileAttachments({
    client,
    sessionId,
    scopeKey,
    enabled: connected,
    showToast: ignoreToast
  })
  const images = useMobileNativeChatImageAttachments({
    client,
    agent: controller.nativeChatAgent,
    activeHandleRef,
    deviceTokenRef,
    getActiveWorktreeConnectionId: noConnectionId,
    connState,
    scopeKey,
    enabled: connected,
    structuredNativeChat: true,
    files: files.files,
    onFilesSent: files.removeFiles,
    showToast: ignoreToast,
    onSendError: sendError.show,
    baseSend: controller.handleNativeChatSendWithOutcome,
    readSeededLaunchDraft: controller.readSeededLaunchDraft,
    onAttachSuccess: triggerSelection,
    onError: triggerError
  })
  const structuredComposer = useMobileNativeChatStructuredComposer({
    client,
    hostId,
    sessionId,
    structured: true,
    connected,
    acceptsFiles: agentSessionHostSupport.phoneAttachments,
    conversationCommands: controller.nativeChatSessionOptions?.controller.conversationCommands,
    sharedSkills: agentSessionHostSupport.sharedSkills === true,
    consult: agentSessionHostSupport.consult === true,
    skillCatalogRef: controller.nativeChatSkillCatalogRef,
    files
  })
  const getSendCompletionGeneration = useMobileSendCompletionGeneration({
    onBlur: ignoreBlur,
    surfaceKey: scopeKey ?? ''
  })
  return (
    <MobileNativeChatOverlay
      controller={controller}
      onOpenFile={ignoreFileOpen}
      images={images}
      structuredComposer={structuredComposer}
      onMicPress={undefined}
      micActive={false}
      dictationMode={undefined}
      onMicPressIn={ignoreBlur}
      onMicPressOut={ignoreBlur}
      inputLockReason={connected ? null : 'disconnected'}
      sendErrorMessage={sendError.message}
      onClearSendError={sendError.clear}
      sendSurfaceId={scopeKey ?? ''}
      sessionId={sessionId}
      getSendCompletionGeneration={getSendCompletionGeneration}
      keyboardInset={keyboardInset}
      onConsultError={sendError.show}
    />
  )
}

/**
 * The phone's condensed view of a workstream: what needs you, the decisions waiting on you one at a
 * time, and the liaison chat. A host without the liaison shows a notice, and its list rows never
 * open this screen.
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
  const insets = useSafeAreaInsets()
  const keyboard = useSoftKeyboard()
  const [answerFocused, setAnswerFocused] = useState(false)
  const entries = useWorkstreams({ client, connState, hostCapabilities })
  const entry = entries.find(({ summary }) => summary.id === workstreamId) ?? null
  const capable = hostSupportsWorkstreamLiaison(hostCapabilities)
  const needsYou = entry === null ? 0 : needsYouCount(entry)
  const notice = entry === null ? null : chatNotice(entry)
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
          onPress={onBack}
        >
          <ChevronLeft size={22} color={colors.textSecondary} />
        </Pressable>
        {entry ? <WorkstreamStatusGlyph phase={phaseOfRollup(entry.summary.rollup)} /> : null}
        <Text style={styles.heading} numberOfLines={1}>
          {entry?.summary.name ?? title}
        </Text>
        {needsYou > 0 ? (
          <View style={styles.chip}>
            <Text style={styles.chipLabel}>{`${needsYou} need you`}</Text>
          </View>
        ) : null}
      </View>
      {!capable ? (
        <View style={styles.centered}>
          <Text style={styles.notice}>This desktop does not support the workstream dashboard.</Text>
        </View>
      ) : entry === null ? (
        <View style={styles.centered}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
        </View>
      ) : (
        <>
          <ScrollView style={decisionAreaStyle} keyboardShouldPersistTaps="handled">
            <StatusSummary entry={entry} />
            <DecisionCards
              client={client}
              workstreamId={entry.summary.id}
              decisions={entry.decisions}
              todos={entry.todos}
              onAnswerFocusChange={setAnswerFocused}
            />
          </ScrollView>
          <View style={answerOwnsKeyboard ? styles.hidden : styles.chat}>
            {notice !== null || entry.liaison === null || entry.liaison.agentSessionId === null ? (
              <View style={styles.centered}>
                <Text style={styles.notice}>{notice ?? 'The liaison is starting.'}</Text>
              </View>
            ) : (
              <LiaisonChat
                client={client}
                connState={connState}
                hostId={hostId}
                hostCapabilities={hostCapabilities}
                worktreeId={worktreeIdOfWorkspaceKey(entry.summary.home.workspaceKey)}
                sessionId={entry.liaison.agentSessionId}
                agent={entry.liaison.agent}
                keyboardInset={keyboard.height}
              />
            )}
          </View>
        </>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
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
  strip: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md
  },
  tile: {
    flex: 1,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  tileValue: {
    fontSize: typography.titleSize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  tileLabel: { fontSize: typography.metaSize, color: colors.textMuted },
  needsYou: { color: colors.statusAmber },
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
  decisionArea: { flexGrow: 0 },
  decisionAreaFocused: { flex: 1 },
  chat: { flex: 1 },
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
})
