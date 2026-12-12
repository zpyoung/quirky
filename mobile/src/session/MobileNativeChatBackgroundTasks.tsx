import {
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import {
  Dimensions,
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native'
import {
  Activity,
  Bot,
  ChevronDown,
  CircleAlert,
  CircleHelp,
  SquareTerminal,
  Workflow
} from 'lucide-react-native'
import {
  NATIVE_CHAT_TASK_COPY,
  nativeChatTaskStripEnglish,
  type NativeChatTaskRow,
  type NativeChatTaskStrip
} from '../../../src/shared/native-chat-task-roster'
import type { AgentChildRowModel } from '../../../src/shared/agent-child-row-model'
import type { AgentSessionBackgroundTask } from '../../../src/shared/agent-session-wire'
import { sayBackgroundTaskEnglish as say } from '../../../src/shared/background-task-copy'
import {
  backgroundTasksHeaderContent,
  backgroundTasksHeaderText,
  NARROW_BACKGROUND_TASKS_STRIP_REM
} from '../../../src/shared/background-task-header-content'
import {
  backgroundTaskGroupLabel,
  backgroundTaskRowMeta,
  backgroundTaskRowStopId,
  backgroundTasksStripTicks,
  buildBackgroundTaskGroups,
  buildBackgroundTaskGroupsFromViews
} from '../../../src/shared/background-task-roster'
import { AgentStateDot } from '../components/AgentStateDot'
import { useNow } from '../hooks/use-now'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { MobileStructuredBackgroundTasks } from './use-mobile-structured-background-tasks'
import {
  useMobileBackgroundTaskStops,
  type MobileBackgroundTaskStopping as Stopping
} from './use-mobile-background-task-stops'
import { mobileAgentChildRowName, mobileAgentChildRowText } from './mobile-agent-child-row-text'
import { MobileNativeChatSubagentDetailsContext } from './mobile-native-chat-subagent-details-context'
import {
  mobileNativeChatSubagentDetailLines,
  mobileNativeChatTaskOpening,
  nativeChatTaskSubagentEntry,
  type MobileNativeChatTaskReveal
} from './mobile-native-chat-task-select'

type TaskKind = AgentSessionBackgroundTask['kind']

function KindIcon({ kind, size }: { kind: TaskKind; size: number }): React.JSX.Element {
  useMobileColorScheme()
  const props = { size, color: kindIconColor(kind), strokeWidth: 2 }
  switch (kind) {
    case 'agent':
      return <Bot {...props} />
    case 'command':
      return <SquareTerminal {...props} />
    case 'monitor':
      return <Activity {...props} />
    case 'workflow':
      return <Workflow {...props} />
    case 'unknown':
      return <CircleHelp {...props} />
  }
}

const ROW_ICON_SIZE = 14

// React Native has no root font; its points stand in for desktop's 16 px rem.
const NARROW_STRIP_WIDTH = NARROW_BACKGROUND_TASKS_STRIP_REM * 16

// Monitoring is drawn in the same amber everywhere it shows; the other kinds are plain markers.
function kindIconColor(kind: TaskKind): string {
  return kind === 'monitor' ? colors.statusBlue : colors.textMuted
}

/** What a host row's task is in the chat's roster, which knows the prompt it waits on. */
type RosterTaskLookup = (row: AgentChildRowModel) => NativeChatTaskRow | undefined

/** Where the row a selection opened the list to registers itself, and reports each layout, so the
 *  list can scroll to it. */
type RevealedRowTarget = { ref: RefObject<View | null>; onLayout: () => void }

function TaskRow({
  row,
  now,
  hostNow,
  supportsTaskStop,
  stopping,
  onStop,
  rosterTask,
  onSelect,
  revealedTaskId,
  revealTarget
}: {
  row: AgentChildRowModel
  now: number
  /** `now` on the host's clock, which stamps every elapsed anchor. */
  hostNow: number
  supportsTaskStop: boolean
  stopping: Stopping
  onStop: (taskId: string) => void
  rosterTask: RosterTaskLookup
  onSelect: (task: NativeChatTaskRow) => void
  /** The task selected on its card, whose row stands out once the list opens to it. */
  revealedTaskId: string | null
  revealTarget: RevealedRowTarget
}): React.JSX.Element {
  useMobileColorScheme()
  const { lead, trail } = mobileAgentChildRowText(row, now)
  const meta = backgroundTaskRowMeta(row, hostNow)
  const stopId = backgroundTaskRowStopId(row, supportsTaskStop)
  const busy = stopId !== null && stopping.taskIds.has(stopId)
  const task = rosterTask(row)
  // the row is its own detail, so only a prompt it waits on gives it somewhere to open
  const opensPrompt = task !== undefined && mobileNativeChatTaskOpening(task)?.kind === 'prompt'
  const summary = (
    <>
      <KindIcon kind={row.kind} size={14} />
      <AgentStateDot state={row.displayState} />
      <Text style={styles.rowText} numberOfLines={1} ellipsizeMode="tail">
        <Text style={styles.lead}>{lead}</Text>
        {trail ? <Text style={styles.trail}>{` · ${trail}`}</Text> : null}
      </Text>
      {meta ? (
        // Reticks every second; screen readers hear the row's state, not its clock.
        <Text style={styles.meta} importantForAccessibility="no" accessibilityElementsHidden>
          {meta}
        </Text>
      ) : null}
    </>
  )
  const revealed = revealedTaskId !== null && revealedTaskId === (row.providerId ?? row.id)
  return (
    <>
      <View
        testID="background-task-row"
        style={[styles.row, revealed && styles.revealed]}
        {...(revealed ? revealTarget : {})}
      >
        {task && opensPrompt ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${task.label}, ${NATIVE_CHAT_TASK_COPY.state[task.state]}`}
            hitSlop={4}
            style={({ pressed }) => [styles.rowSummary, pressed && styles.pressed]}
            onPress={() => onSelect(task)}
          >
            {summary}
          </Pressable>
        ) : (
          <View style={styles.rowSummary}>{summary}</View>
        )}
        {stopId !== null ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={say('stopTask', { value0: mobileAgentChildRowName(row) })}
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            hitSlop={6}
            style={({ pressed }) => [
              styles.textAction,
              pressed && styles.pressed,
              busy && styles.disabled
            ]}
            onPress={() => onStop(stopId)}
          >
            <Text style={styles.actionLabel}>{say('stop')}</Text>
          </Pressable>
        ) : null}
      </View>
      {row.owned.length > 0 ? (
        // Work a child owns (its shell, a nested agent) reads beneath it, not in its kind's group.
        <View style={styles.owned}>
          {row.owned.map((owned) => (
            <TaskRow
              key={owned.id}
              row={owned}
              now={now}
              hostNow={hostNow}
              supportsTaskStop={supportsTaskStop}
              stopping={stopping}
              onStop={onStop}
              rosterTask={rosterTask}
              onSelect={onSelect}
              revealedTaskId={revealedTaskId}
              revealTarget={revealTarget}
            />
          ))}
        </View>
      ) : null}
    </>
  )
}

/** A running subagent in the open strip: pressing it opens the prompt it waits on, else its detail
 *  beneath it, as the task card shows it. */
function RosterAgentRow({
  task,
  detailOpen,
  onPress,
  revealTarget
}: {
  task: NativeChatTaskRow
  detailOpen: boolean
  onPress: (task: NativeChatTaskRow) => void
  /** Set on the row a selection on its card opened the list to. */
  revealTarget: RevealedRowTarget | undefined
}): React.JSX.Element {
  useMobileColorScheme()
  const details = useContext(MobileNativeChatSubagentDetailsContext)
  const state = NATIVE_CHAT_TASK_COPY.state[task.state]
  const opensPrompt = mobileNativeChatTaskOpening(task)?.kind === 'prompt'
  const { facts, hint } = detailOpen
    ? mobileNativeChatSubagentDetailLines(nativeChatTaskSubagentEntry(task), details?.get(task.id))
    : { facts: '', hint: undefined }
  return (
    <>
      <Pressable
        testID="background-task-roster-row"
        accessibilityRole="button"
        accessibilityLabel={`${task.label}, ${state}`}
        {...(opensPrompt ? {} : { accessibilityState: { expanded: detailOpen } })}
        {...revealTarget}
        hitSlop={4}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        onPress={() => onPress(task)}
      >
        {task.state === 'needs-you' ? (
          <CircleAlert size={ROW_ICON_SIZE} color={colors.statusAmber} strokeWidth={2} />
        ) : (
          <KindIcon kind="agent" size={ROW_ICON_SIZE} />
        )}
        <Text style={styles.rowText} numberOfLines={1} ellipsizeMode="tail">
          <Text style={styles.lead}>{task.label}</Text>
          <Text style={styles.trail}>{` · ${state}`}</Text>
        </Text>
      </Pressable>
      {detailOpen && (facts || hint) ? (
        <View testID="background-task-roster-detail" style={styles.rosterDetail}>
          {facts ? <Text style={styles.trail}>{facts}</Text> : null}
          {hint ? (
            <Text style={styles.trail} numberOfLines={3}>
              {hint}
            </Text>
          ) : null}
        </View>
      ) : null}
    </>
  )
}

/** The session's running child work — agents, shells, monitors, workflows — as one collapsible box
 *  above the composer. Desktop parity: `NativeChatBackgroundTasksStatus`, from the same host roster
 *  and the same shared grouping, header and Stop rules. Mounted per conversation, so its open and
 *  stopping state outlive the moment a sequential fan-out's roster empties between children. */
function MobileNativeChatBackgroundTasksImpl({
  tasks,
  roster,
  onOpenPrompt,
  revealed = null
}: {
  tasks: MobileStructuredBackgroundTasks
  /** The chat's task roster across turns, which the strip counts: null once nothing runs.
   *  Absent, the host's background tasks alone decide. */
  roster?: NativeChatTaskStrip | null
  /** Shows the open prompt above the composer that a selected task waits on. */
  onOpenPrompt?: (promptId: string) => void
  /** The running task the reader selected on its card: the list opens to its row once. */
  revealed?: MobileNativeChatTaskReveal | null
}): React.JSX.Element | null {
  useMobileColorScheme()
  const { view, rowContext } = tasks
  // the roster decides: the strip goes once nothing runs, unless unlisted work does
  const show = roster === undefined ? view.show : roster !== null || view.incomplete
  const rosterWords = roster ? nativeChatTaskStripEnglish(roster) : null
  const rosterAgents = roster ? roster.runningTasks.filter((task) => task.kind === 'agent') : []
  const [expanded, setExpanded] = useState(false)
  const [detailTaskId, setDetailTaskId] = useState<string | null>(null)
  const [openedFor, setOpenedFor] = useState(revealed)
  const [revealedTaskId, setRevealedTaskId] = useState<string | null>(null)
  if (revealed !== openedFor) {
    setOpenedFor(revealed)
    if (revealed) {
      const { taskId } = revealed
      setExpanded(true)
      setRevealedTaskId(taskId)
      if (rosterAgents.some((task) => task.id === taskId)) {
        setDetailTaskId(taskId)
      }
    }
  }
  const rosterTasks = useMemo(
    () => new Map((roster?.runningTasks ?? []).map((task) => [task.id, task])),
    [roster]
  )
  const scroller = useRef<ScrollView | null>(null)
  const content = useRef<View | null>(null)
  const revealedRow = useRef<View | null>(null)
  const scrollPending = useRef(false)
  // the list is capped in height, so a late task's row opens out of view unless scrolled to
  const scrollToRevealedRow = useCallback((): void => {
    const row = revealedRow.current
    const list = content.current
    if (!scrollPending.current || !row || !list) {
      return
    }
    row.measureLayout(list, (_left, top) => {
      scrollPending.current = false
      scroller.current?.scrollTo({ y: top, animated: false })
    })
  }, [])
  useLayoutEffect(() => {
    if (openedFor) {
      scrollPending.current = true
      scrollToRevealedRow()
    }
  }, [openedFor, scrollToRevealedRow])
  const revealTarget = useMemo<RevealedRowTarget>(
    () => ({ ref: revealedRow, onLayout: scrollToRevealedRow }),
    [scrollToRevealedRow]
  )
  // Before the first layout, the window less the strip's own margins, so it opens in its final form.
  const [narrow, setNarrow] = useState(
    () => Dimensions.get('window').width - 2 * spacing.lg < NARROW_STRIP_WIDTH
  )
  const { stopping, onStop } = useMobileBackgroundTaskStops(tasks)
  const groups = useMemo(
    () =>
      view.children !== undefined
        ? buildBackgroundTaskGroupsFromViews(view.children, rowContext)
        : buildBackgroundTaskGroups(view.tasks, view.settledTasks, say),
    [view.children, view.tasks, view.settledTasks, rowContext]
  )
  const now = useNow(1_000, show && backgroundTasksStripTicks(groups, expanded))
  if (!show) {
    return null
  }
  // Elapsed anchors are host-stamped; read them on the host's clock, as the turn bar's start is.
  const hostNow = now - rowContext.hostClockOffsetMs
  const header = backgroundTasksHeaderContent(groups, { narrow, now: hostNow }, say)

  const onLayout = (event: LayoutChangeEvent): void => {
    setNarrow(event.nativeEvent.layout.width < NARROW_STRIP_WIDTH)
  }
  const selectTask = (task: NativeChatTaskRow): void => {
    const opening = mobileNativeChatTaskOpening(task)
    if (opening?.kind === 'prompt') {
      // the prompt waits above the composer; folding the list keeps it in view
      setExpanded(false)
      setRevealedTaskId(null)
      onOpenPrompt?.(opening.promptId)
    } else if (opening?.kind === 'detail') {
      setDetailTaskId((current) => (current === opening.taskId ? null : opening.taskId))
    }
  }
  const rosterTask: RosterTaskLookup = (row) => rosterTasks.get(row.providerId ?? row.id)

  return (
    <View style={styles.list} onLayout={onLayout} testID="background-tasks-strip">
      <View style={styles.box}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={
            rosterWords
              ? [rosterWords.running, ...(rosterWords.needsYou ? [rosterWords.needsYou] : [])].join(
                  ', '
                )
              : backgroundTasksHeaderText(header)
          }
          hitSlop={spacing.xs}
          style={({ pressed }) => [styles.header, pressed && styles.pressed]}
          onPress={() => {
            setExpanded(!expanded)
            setRevealedTaskId(null)
          }}
        >
          {roster && rosterWords ? (
            <View style={styles.headerText}>
              <Text style={styles.segmentText} numberOfLines={1} ellipsizeMode="tail">
                {rosterWords.running}
              </Text>
              {rosterWords.needsYou ? (
                <View style={styles.segment}>
                  <Text style={styles.separator}>·</Text>
                  <CircleAlert size={12} color={colors.statusAmber} strokeWidth={2} />
                  <Text style={styles.needsYou} numberOfLines={1}>
                    {rosterWords.needsYou}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : (
            <View style={styles.headerText}>
              {header.segments.map((segment, index) => {
                return (
                  <View key={segment.kind ?? 'total'} style={styles.segment}>
                    {index > 0 ? <Text style={styles.separator}>·</Text> : null}
                    {segment.kind ? (
                      // The turn owns the voice: same icons, dimmed until it ends.
                      <View style={view.isMonitoring ? undefined : styles.dimmed}>
                        <KindIcon kind={segment.kind} size={12} />
                      </View>
                    ) : null}
                    <Text style={styles.segmentText} numberOfLines={1} ellipsizeMode="tail">
                      {segment.text}
                    </Text>
                  </View>
                )
              })}
              {header.detail ? (
                <Text style={styles.detail} numberOfLines={1} ellipsizeMode="tail">
                  {header.segments.length > 0 ? `— ${header.detail}` : header.detail}
                </Text>
              ) : null}
            </View>
          )}
          <View style={expanded ? styles.caretOpen : undefined}>
            <ChevronDown size={14} color={colors.textMuted} strokeWidth={2} />
          </View>
        </Pressable>
        {expanded ? (
          <ScrollView ref={scroller} style={styles.body} nestedScrollEnabled>
            <View ref={content} collapsable={false} testID="background-tasks-content">
              {rosterAgents.length > 0 ? (
                <View style={styles.group}>
                  <Text style={styles.groupLabel}>{backgroundTaskGroupLabel('agent', say)}</Text>
                  {rosterAgents.map((task) => (
                    <RosterAgentRow
                      key={task.id}
                      task={task}
                      detailOpen={detailTaskId === task.id}
                      onPress={selectTask}
                      revealTarget={revealedTaskId === task.id ? revealTarget : undefined}
                    />
                  ))}
                </View>
              ) : null}
              {groups.length > 0 ? (
                groups.map((group) => (
                  <View key={group.kind} style={styles.group}>
                    <Text style={styles.groupLabel}>
                      {backgroundTaskGroupLabel(group.kind, say)}
                    </Text>
                    {group.tasks.map((entry) => (
                      <TaskRow
                        key={entry.row.id}
                        row={entry.row}
                        now={now}
                        hostNow={hostNow}
                        supportsTaskStop={view.supportsStop}
                        stopping={stopping}
                        onStop={onStop}
                        rosterTask={rosterTask}
                        onSelect={selectTask}
                        revealedTaskId={revealedTaskId}
                        revealTarget={revealTarget}
                      />
                    ))}
                  </View>
                ))
              ) : rosterAgents.length > 0 ? null : (
                <Text style={styles.unavailable}>{say('detailsUnavailable')}</Text>
              )}
              {view.incomplete && groups.length > 0 ? (
                <Text style={styles.unavailable}>{say('detailsUnavailable')}</Text>
              ) : null}
              {view.offersStopAll ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={say('stopAll')}
                  accessibilityState={{ disabled: stopping.all }}
                  disabled={stopping.all}
                  hitSlop={6}
                  style={({ pressed }) => [
                    styles.textAction,
                    styles.stopAll,
                    pressed && styles.pressed,
                    stopping.all && styles.disabled
                  ]}
                  onPress={() => onStop()}
                >
                  <Text style={styles.actionLabel}>{say('stop')}</Text>
                </Pressable>
              ) : null}
            </View>
          </ScrollView>
        ) : null}
      </View>
    </View>
  )
}

export const MobileNativeChatBackgroundTasks = memo(MobileNativeChatBackgroundTasksImpl)

// hitSlop requests 44pt hit rects; compact native parent bounds still limit their reach.
const MIN_TOUCH_TARGET = 44

const styles = themedStyleSheet(() => ({
  list: {
    marginHorizontal: spacing.lg,
    marginVertical: spacing.xs
  },
  box: {
    backgroundColor: colors.bgPanel,
    borderRadius: radii.row,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    overflow: 'hidden'
  },
  header: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md
  },
  headerText: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    overflow: 'hidden'
  },
  // Every piece may shrink, so large Dynamic Type ellipsizes the header instead of clipping it.
  segment: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 1,
    minWidth: 0
  },
  separator: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  segmentText: {
    flexShrink: 1,
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '500'
  },
  detail: {
    flexShrink: 1,
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  needsYou: {
    flexShrink: 0,
    color: colors.statusAmber,
    fontSize: typography.metaSize
  },
  dimmed: {
    opacity: 0.4
  },
  caretOpen: {
    transform: [{ rotate: '180deg' }]
  },
  body: {
    maxHeight: 220,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle
  },
  group: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xs
  },
  groupLabel: {
    color: colors.textMuted,
    fontSize: 10,
    fontFamily: typography.monoFamily,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    paddingBottom: spacing.xs / 2
  },
  row: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  rowSummary: {
    flex: 1,
    minWidth: 0,
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  revealed: {
    backgroundColor: colors.bgRaised,
    borderRadius: radii.row
  },
  owned: {
    marginLeft: spacing.lg
  },
  rosterDetail: {
    marginLeft: ROW_ICON_SIZE + spacing.sm,
    paddingBottom: spacing.xs,
    gap: spacing.xs / 2
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    fontSize: typography.metaSize
  },
  lead: {
    color: colors.textPrimary,
    fontWeight: '500'
  },
  trail: {
    color: colors.textMuted
  },
  meta: {
    color: colors.textMuted,
    fontSize: 10,
    fontFamily: typography.monoFamily
  },
  unavailable: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    padding: spacing.md
  },
  textAction: {
    minHeight: 32,
    minWidth: MIN_TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    borderRadius: radii.button
  },
  stopAll: {
    alignSelf: 'flex-start',
    marginHorizontal: spacing.sm
  },
  actionLabel: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '500'
  },
  pressed: {
    backgroundColor: colors.bgRaised
  },
  disabled: {
    opacity: 0.5
  }
}))
