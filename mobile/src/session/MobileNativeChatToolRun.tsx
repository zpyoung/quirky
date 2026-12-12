import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  Animated,
  Pressable,
  Platform,
  type ScrollView,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent
} from 'react-native'
import { Check } from 'lucide-react-native'
import {
  NATIVE_CHAT_TOOL_ACTIVITY_COPY,
  selectActiveToolCall
} from '../../../src/shared/native-chat-tool-activity'
import { nativeChatToolLineIdentity } from '../../../src/shared/native-chat-tool-line-identity'
import { pairNativeChatToolResults } from '../../../src/shared/native-chat-tool-pairing'
import { nativeChatToolRunOutcome } from '../../../src/shared/native-chat-tool-run-outcome'
import { nativeChatWorkRunBlockSteps } from '../../../src/shared/native-chat-work-run-block-steps'
import {
  nativeChatWorkRunDisclosure,
  nativeChatWorkRunWorking
} from '../../../src/shared/native-chat-work-run-disclosure'
import {
  formatNativeChatStepDuration,
  nativeChatWorkRunDurationMs,
  nativeChatWorkRunStartedAt
} from '../../../src/shared/native-chat-work-run-duration'
import {
  nativeChatWorkRunStepFailed,
  nativeChatWorkRunToolOutcome,
  type NativeChatWorkRunStep,
  type NativeChatWorkRunToolOutcome
} from '../../../src/shared/native-chat-work-run-steps'
import {
  nativeChatWorkRunPhraseEnglish,
  nativeChatWorkRunPhrases,
  summarizeNativeChatWorkRun,
  type NativeChatWorkRunPhrase
} from '../../../src/shared/native-chat-work-run-summary'
import { countToolCalls } from '../../../src/shared/native-chat-tool-summary'
import { buildEditCards } from '../../../src/shared/native-chat-edit-cards'
import type {
  NativeChatBlock,
  NativeChatToolCallBlock
} from '../../../src/shared/native-chat-types'
import { buildNativeChatTaskListRows } from '../../../src/shared/native-chat-task-list-history'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { mobileNativeChatToolCategoryColor } from './mobile-native-chat-tool-category-colors'
import { useMobileNativeChatRunEnv } from './mobile-native-chat-run-env'
import { MobileNativeChatToolLine } from './MobileNativeChatToolLine'
import { MobileNativeChatDiffCard } from './MobileNativeChatDiffCard'
import { MobileNativeChatTaskList } from './MobileNativeChatTaskList'
import { MobileNativeChatOpenedDetailContext } from './mobile-native-chat-opened-detail'
import {
  MAX_DISCLOSURES,
  MobileNativeChatDisclosureContext,
  useMobileNativeChatRunOverride
} from './mobile-native-chat-disclosure-store'
import { toolStyles as styles, toolType } from './mobile-native-chat-tool-styles'
import { mobileNativeChatMemberId } from './MobileNativeChatScrollHold'
import { MobileNativeChatOwnedScrollView } from './MobileNativeChatOwnedScrollView'
import type {
  MobileNativeChatToolRunAsides,
  MobileNativeChatToolRunProps
} from './mobile-native-chat-tool-run-props'
export type { MobileNativeChatToolRunAsides } from './mobile-native-chat-tool-run-props'

/** Desktop's 18rem: an opened run lists this much before it scrolls in place. */
const MEMBERS_MIN_HEIGHT = 288
/** Desktop's `NATIVE_CHAT_FOLLOW_REARM_PX`: this close to the end, the box follows new work. */
const FOLLOW_REARM_PX = 24

function fill(template: string, value: number): string {
  return template.replaceAll('{{value0}}', String(value))
}

/** Desktop's `animate-pulse` on a live run's sentence. One element either way, so the
 *  header never remounts as the run settles. */
function PulsingText({
  pulsing,
  style,
  children
}: {
  pulsing: boolean
  style?: React.ComponentProps<typeof Animated.Text>['style']
  children: React.ReactNode
}): React.JSX.Element {
  useMobileColorScheme()
  const opacity = useRef(new Animated.Value(1)).current
  useEffect(() => {
    if (!pulsing) {
      opacity.setValue(1)
      return
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.5, duration: 1000, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 1000, useNativeDriver: true })
      ])
    )
    animation.start()
    return () => animation.stop()
  }, [opacity, pulsing])
  return (
    <Animated.Text style={[style, { opacity }]} numberOfLines={2}>
      {children}
    </Animated.Text>
  )
}

/** Desktop parity: `NativeChatToolRunMembers`. An opened run's members in a bounded
 *  box, so live work fills it instead of lengthening the chat. A live run opens on
 *  what it is doing now and follows it while the reader stays at the end. */
function ToolRunMembers({
  followKey,
  startsAtEnd,
  memoryKey,
  owner,
  children
}: {
  /** How much work the run holds: a reader at the end follows it growing. Opening a detail
   *  must not count. */
  followKey: number
  startsAtEnd: boolean
  /** The run's disclosure key. The list recycles rows; the box comes back as the reader left it. */
  memoryKey?: string
  owner?: string
  children: React.ReactNode
}): React.JSX.Element {
  useMobileColorScheme()
  const { height } = useWindowDimensions()
  const store = useContext(MobileNativeChatDisclosureContext)
  const runScroll = store?.runScroll
  const owned = Platform.OS === 'web' && store !== null
  const [remembered] = useState(() =>
    memoryKey === undefined ? undefined : runScroll?.get(memoryKey)
  )
  const scroller = useRef<ScrollView>(null)
  const followsEnd = useRef(remembered?.followsEnd ?? startsAtEnd)
  const pendingRestore = useRef(remembered !== undefined && !remembered.followsEnd)
  // Desktop's rule: follow when the work changes, and only if the reader was at the end before
  // it. Resolved here, with the update, so a later detail opening never inherits a follow.
  useLayoutEffect(() => {
    if (!owned && followsEnd.current) {
      scroller.current?.scrollToEnd({ animated: false })
    }
  }, [followKey, owned])
  const details = useRef(new Map<string, number>())
  const [openedHeight, setOpenedHeight] = useState(0)
  // Room for the list plus what the reader has opened in it, up to half the screen.
  const reportDetail = useCallback((detailId: string, detailHeight: number | null) => {
    if (detailHeight === null) {
      details.current.delete(detailId)
    } else {
      details.current.set(detailId, detailHeight)
    }
    let total = 0
    for (const value of details.current.values()) {
      total += value
    }
    setOpenedHeight(total)
  }, [])
  const onScroll = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent
    followsEnd.current =
      contentSize.height - contentOffset.y - layoutMeasurement.height <= FOLLOW_REARM_PX
    if (!owned && runScroll && memoryKey !== undefined) {
      runScroll.delete(memoryKey)
      runScroll.set(memoryKey, { top: contentOffset.y, followsEnd: followsEnd.current })
      if (runScroll.size > MAX_DISCLOSURES) {
        const oldest = runScroll.keys().next().value
        if (oldest !== undefined) {
          runScroll.delete(oldest)
        }
      }
    }
  }
  // The remembered offset needs the rows laid out first, which the box's first size reports.
  const onContentSizeChange = () => {
    if (!owned && pendingRestore.current && remembered) {
      pendingRestore.current = false
      scroller.current?.scrollTo({ y: remembered.top, animated: false })
    }
  }
  return (
    <MobileNativeChatOpenedDetailContext.Provider value={reportDetail}>
      <MobileNativeChatOwnedScrollView
        positionKey={memoryKey ?? `run:${owner ?? 'local'}`}
        rootIdentity={`run:${owner ?? 'local'}`}
        owner={owner}
        initialFollow={startsAtEnd}
        followKey={followKey}
        ref={scroller}
        style={[
          styles.members,
          { maxHeight: Math.min(height / 2, MEMBERS_MIN_HEIGHT + openedHeight) }
        ]}
        nestedScrollEnabled
        // As the transcript's own list: a row or file tap lands while the composer's keyboard is up.
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={32}
        onScroll={onScroll}
        onContentSizeChange={onContentSizeChange}
      >
        {children}
      </MobileNativeChatOwnedScrollView>
    </MobileNativeChatOpenedDetailContext.Provider>
  )
}

function phrase(name: NativeChatWorkRunPhrase, count: number): string {
  return nativeChatWorkRunPhraseEnglish(name, count)
}

/** Ticks once a second while `active`; a recycled row unmounts and stops its clock. */
function useTickingNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) {
      return
    }
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

/** Desktop parity: `WorkRun`. One line that sums up a run's steps and discloses them: Worked for,
 *  the counts and a dot per tool kind, or Working with its clock while live. Failures always
 *  show, however the run is folded. */
export function ToolRun({
  blocks,
  plan,
  producer,
  disclosureId,
  asides,
  activeTurnIsWorking,
  trailing,
  awaitingAnswer = false,
  previousTodoWrite,
  previousUpdatePlan,
  fontScale = 1,
  onOpenFile
}: MobileNativeChatToolRunProps): React.JSX.Element {
  const scheme = useMobileColorScheme()
  const { workDetail, hostClockOffsetMs } = useMobileNativeChatRunEnv()
  const runKey = disclosureId === undefined ? undefined : `run:${disclosureId}`
  // Rows drawn among the calls count as work too: a reader at the end follows them arriving.
  const asideCount = asides
    ? asides.after.length +
      Array.from(asides.before.values()).reduce((count, rows) => count + rows.length, 0)
    : 0
  const own = useMemo(() => {
    if (plan) {
      return null
    }
    const seen = new Map<string, number>()
    return nativeChatWorkRunBlockSteps(blocks, {
      turnEnded: activeTurnIsWorking === false,
      observedAt: null,
      // a run without a plan stays cheap until opened: pairing waits for the member list
      pairResults: false,
      keyOf: (block) => `${runKey ?? 'run'}:${nativeChatToolLineIdentity(block, seen, true)}`
    })
  }, [activeTurnIsWorking, blocks, plan, runKey])
  const steps = plan?.steps ?? own?.steps ?? NO_STEPS
  const blockSteps = plan?.blockSteps ?? own?.blockSteps
  const stepKeys = useMemo(() => plan?.stepKeys ?? steps.map((step) => step.key), [plan, steps])
  const [override, setOverride] = useMobileNativeChatRunOverride(stepKeys)
  const disclosure = nativeChatWorkRunDisclosure({
    steps,
    live: activeTurnIsWorking === true,
    workDetail,
    override
  })
  // Live is the turn's state, not a call's: deriving it from "some call is running" flipped the
  // header to settled and back around every call. A run narration closed stays live while the
  // disclosure still shows its step in progress.
  const live =
    activeTurnIsWorking === true && !awaitingAnswer
      ? nativeChatWorkRunWorking({ live: true, trailing: trailing !== false, disclosure })
      : selectActiveToolCall(blocks, { activeTurnIsWorking }) !== null
  const open = disclosure.expanded
  const summary = summarizeNativeChatWorkRun(steps)
  const phrases = nativeChatWorkRunPhrases(summary)
    .map(({ phrase: name, count }) => phrase(name, count))
    .join(', ')
  const startedAt = hostClockOffsetMs === undefined ? undefined : nativeChatWorkRunStartedAt(steps)
  const now = useTickingNow(live && startedAt !== undefined)
  const elapsed =
    live && startedAt !== undefined && hostClockOffsetMs !== undefined
      ? formatNativeChatStepDuration(Math.max(0, now - hostClockOffsetMs - startedAt))
      : null
  const duration = live
    ? null
    : formatNativeChatStepDuration(nativeChatWorkRunDurationMs(steps, plan?.boundaryAt))
  const title = live ? 'Working' : duration ? `Worked for ${duration}` : null
  const parts = [
    ...(producer ? [producer] : []),
    ...(title ? [title] : []),
    ...(elapsed ? [elapsed] : []),
    ...(phrases ? [title ? phrases : `${phrases.charAt(0).toUpperCase()}${phrases.slice(1)}`] : [])
  ]
  const callCount = countToolCalls(blocks)
  const fallbackLabel =
    callCount === 0
      ? 'Result'
      : callCount === 1
        ? NATIVE_CHAT_TOOL_ACTIVITY_COPY.countOne
        : fill(NATIVE_CHAT_TOOL_ACTIVITY_COPY.countN, callCount)
  const outcome = nativeChatToolRunOutcome(blocks, { activeTurnIsWorking })
  const shown = useMemo(() => new Set(disclosure.visible), [disclosure.visible])
  const { testFailedBlocks, outcomes } = useMemo(() => {
    const toolSteps = new Map(
      steps.flatMap((step) => (step.kind === 'tool' ? [[step.key, step] as const] : []))
    )
    const failed = new Set<NativeChatBlock>()
    const byBlock = new Map<NativeChatBlock, NativeChatWorkRunToolOutcome>()
    for (const [block, key] of blockSteps ?? []) {
      const step = toolSteps.get(key)
      if (!step || block.type !== 'tool-call') {
        continue
      }
      byBlock.set(block, step.outcome)
      if (step.testFailed) {
        failed.add(block)
      }
    }
    return { testFailedBlocks: failed, outcomes: byBlock }
  }, [blockSteps, steps])
  // A folded run draws only the steps it shows: its failures and the step in progress.
  const foldedBlocks = useMemo(
    () =>
      open || !blockSteps
        ? blocks
        : blocks.filter((block) => {
            const key = blockSteps.get(block)
            return key !== undefined && shown.has(key)
          }),
    [blockSteps, blocks, open, shown]
  )
  const foldedAsides = useMemo(() => {
    if (open || !asides) {
      return asides
    }
    const keep = (rows: readonly React.JSX.Element[]) =>
      rows.filter((row) => row.key !== null && shown.has(String(row.key)))
    return {
      before: new Map(
        [...asides.before].map(([block, rows]): [NativeChatBlock, React.JSX.Element[]] => [
          block,
          keep(rows)
        ])
      ),
      after: keep(asides.after)
    }
  }, [asides, open, shown])
  const type = toolType(fontScale)
  const label = parts.length > 0 ? parts.join(' · ') : fallbackLabel

  return (
    <View style={styles.run} testID={mobileNativeChatMemberId('run')}>
      {/* One element for the run's whole life: live and settled are states of this
          button, not two buttons. */}
      <Pressable
        style={styles.header}
        onPress={() => setOverride(!open)}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        accessibilityLiveRegion="polite"
      >
        {live ? <ActivityIndicator size="small" color={colors.textMuted} /> : null}
        <PulsingText
          pulsing={false}
          style={[styles.headerSentence, type.row, live && styles.headerSentenceLive]}
        >
          {label}
        </PulsingText>
        {summary.failed > 0 ? (
          // Never shrinks: it is the one thing the reader cannot afford to miss.
          <Text style={[styles.lineMeta, styles.headerMarks, styles.headerFailed, type.meta]}>
            {` · ${fill(NATIVE_CHAT_TOOL_ACTIVITY_COPY.failedCount, summary.failed)}`}
          </Text>
        ) : null}
        {summary.categories.map((category) => (
          <View
            key={category}
            style={[
              styles.headerDot,
              { backgroundColor: mobileNativeChatToolCategoryColor(category, scheme) }
            ]}
          />
        ))}
        {/* Only a stated success is marked done, and never while live. */}
        {!live && outcome.succeeded && summary.failed === 0 ? (
          <Check size={12 * fontScale} color={colors.textMuted} strokeWidth={2} />
        ) : null}
      </Pressable>
      {open ? (
        <ToolRunMembers
          followKey={blocks.length + asideCount}
          startsAtEnd={live}
          memoryKey={runKey}
          owner={disclosureId}
        >
          <ToolRunMemberList
            blocks={blocks}
            testFailedBlocks={testFailedBlocks}
            outcomes={outcomes}
            previousTodoWrite={previousTodoWrite}
            previousUpdatePlan={previousUpdatePlan}
            disclosureId={disclosureId}
            asides={asides}
            fontScale={fontScale}
            onOpenFile={onOpenFile}
          />
        </ToolRunMembers>
      ) : disclosure.visible.length > 0 ? (
        <View style={styles.members}>
          <ToolRunMemberList
            blocks={foldedBlocks}
            testFailedBlocks={testFailedBlocks}
            outcomes={outcomes}
            previousTodoWrite={previousTodoWrite}
            previousUpdatePlan={previousUpdatePlan}
            disclosureId={disclosureId}
            asides={foldedAsides}
            fontScale={fontScale}
            onOpenFile={onOpenFile}
          />
          {disclosure.omitted > 0 ? (
            <Pressable
              onPress={() => setOverride(true)}
              accessibilityRole="button"
              style={styles.showMore}
            >
              <Text style={[styles.headerLatest, type.meta]}>
                {`Show ${disclosure.omitted} more ${disclosure.omitted === 1 ? 'step' : 'steps'}`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const NO_STEPS: readonly NativeChatWorkRunStep[] = []

/** Desktop parity: `NativeChatToolRunMemberList`. Mounted only while the run is open,
 *  so a collapsed run pays for none of the pairing. */
function ToolRunMemberList({
  blocks,
  testFailedBlocks,
  outcomes,
  disclosureId,
  asides,
  previousTodoWrite,
  previousUpdatePlan,
  fontScale,
  onOpenFile
}: {
  blocks: NativeChatBlock[]
  /** Calls whose tests failed, which read as failed whatever their exit code. */
  testFailedBlocks: ReadonlySet<NativeChatBlock>
  /** Each call's planned outcome, which knows when its turn ended around it. */
  outcomes: ReadonlyMap<NativeChatBlock, NativeChatWorkRunToolOutcome>
  disclosureId?: string
  asides?: MobileNativeChatToolRunAsides
  previousTodoWrite?: NativeChatToolCallBlock
  previousUpdatePlan?: NativeChatToolCallBlock
  fontScale: number
  onOpenFile?: (path: string) => void
}): React.JSX.Element {
  useMobileColorScheme()
  const taskLists = useMemo(
    () =>
      buildNativeChatTaskListRows(blocks, {
        todowrite: previousTodoWrite,
        update_plan: previousUpdatePlan
      }),
    [blocks, previousTodoWrite, previousUpdatePlan]
  )
  const { editCards, consumedResults } = useMemo(() => buildEditCards(blocks), [blocks])
  const { resultByCall, pairedResults } = useMemo(() => pairNativeChatToolResults(blocks), [blocks])
  const seen = new Map<string, number>()
  // Each drawn member's line identity: the page's place-hold finds it by this, and a card keyed by
  // it keeps its state when older calls join the run above it.
  const memberSeen = new Map<string, number>()
  const memberIdentity = (block: NativeChatBlock) =>
    nativeChatToolLineIdentity(block, memberSeen, true)
  const member = (block: NativeChatBlock): React.ReactNode => {
    const taskList = taskLists.rows.get(block)
    if (taskList) {
      const id = memberIdentity(block)
      return (
        <View key={`tasks:${id}`} testID={mobileNativeChatMemberId(id)}>
          <MobileNativeChatTaskList
            {...taskList}
            fontScale={fontScale}
            disclosureKey={disclosureId === undefined ? undefined : `tasks:${disclosureId}:${id}`}
          />
        </View>
      )
    }
    const edit = editCards.get(block)
    if (edit) {
      const id = memberIdentity(block)
      return (
        <View key={`edit:${id}`} testID={mobileNativeChatMemberId(id)}>
          {edit.files.map((file, fileIndex) => (
            <MobileNativeChatDiffCard
              key={`${id}:${fileIndex}`}
              file={file}
              rootIdentity={`diff:${id}:${fileIndex}`}
              disclosureKey={
                disclosureId === undefined ? undefined : `diff:${disclosureId}:${id}:${fileIndex}`
              }
              fontScale={fontScale}
              onOpenFile={onOpenFile}
            />
          ))}
        </View>
      )
    }
    // A result its call now owns is drawn by that call's line, not as a row of its own.
    if (
      taskLists.consumedResults.has(block) ||
      consumedResults.has(block) ||
      pairedResults.has(block) ||
      (block.type !== 'tool-call' && block.type !== 'tool-result')
    ) {
      return null
    }
    const lineIdentity = nativeChatToolLineIdentity(block, seen, true)
    const result = block.type === 'tool-call' ? resultByCall.get(block) : undefined
    const testFailed = testFailedBlocks.has(block)
    const outcome =
      block.type === 'tool-call'
        ? (outcomes.get(block) ?? nativeChatWorkRunToolOutcome(block, false))
        : undefined
    // folded or open, a failed call opens on its output: the step the reader must see
    const failed =
      testFailed ||
      (block.type === 'tool-call' &&
        nativeChatWorkRunStepFailed({
          key: lineIdentity,
          kind: 'tool',
          name: block.name,
          input: block.input,
          outcome: outcome ?? 'completed',
          ...(block.exitCode === undefined ? {} : { exitCode: block.exitCode }),
          ...(result?.isError ? { resultError: true } : {})
        }))
    return (
      <MobileNativeChatToolLine
        key={lineIdentity}
        memberId={mobileNativeChatMemberId(memberIdentity(block))}
        block={block}
        result={result}
        initialOpen={failed}
        testFailed={testFailed}
        outcome={outcome}
        disclosureKey={
          disclosureId === undefined ? undefined : `line:${disclosureId}:${lineIdentity}`
        }
        fontScale={fontScale}
        onOpenFile={onOpenFile}
      />
    )
  }

  return (
    <>
      {/* One flat keyed list with or without asides, so a row gaining its first never remounts a line. */}
      {blocks.flatMap((block) => [...(asides?.before.get(block) ?? []), member(block)])}
      {asides?.after}
    </>
  )
}
