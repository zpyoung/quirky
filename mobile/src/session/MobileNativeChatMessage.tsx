import { WorkflowMarkdown } from './workflows/WorkflowFields'
import { memo, useCallback, useContext, useLayoutEffect, useMemo, useRef } from 'react'
import { Text, View } from 'react-native'
import { INLINE_TEXT_SELECTION } from '../components/inline-text-selection'
import { MobileNativeChatLongPressContent as Content } from './MobileNativeChatLongPressContent'
import { splitNativeChatBlocks } from '../../../src/shared/native-chat-tool-fold'
import { selectActiveToolCall } from '../../../src/shared/native-chat-tool-activity'
import {
  isImageRefBlock,
  isSubagentGroupBlock,
  isTextBlock
} from '../../../src/shared/native-chat-types'
import {
  isRenderableSubagentGroup,
  withoutSubagentGroupTwins
} from '../../../src/shared/native-chat-subagent-summary'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../../../src/shared/native-chat-types'
import { MobileSourceCopyButton } from '../components/MobileSourceCopyButton'
import { nativeChatMessagePlainText } from './mobile-native-chat-message-plain-text'
import { nativeChatNoticeBlock } from '../../../src/shared/native-chat-notice'
import { deriveNativeChatRowContent } from '../../../src/shared/native-chat-row-content'
import {
  MobileNativeChatGroupedThought,
  MobileNativeChatReasoningRow
} from './MobileNativeChatReasoningRow'
import { mobileNativeChatRowId } from './MobileNativeChatScrollHold'
import { nativeChatWorkRunEntries } from '../../../src/shared/native-chat-work-run'
import { nativeChatReasoningDisclosureKey } from '../../../src/shared/native-chat-reasoning-row'
import { MobileNativeChatTurnStatus } from './MobileNativeChatTurnStatus'
import { MobileNativeChatTurnStub } from './MobileNativeChatTurnStub'
import type {
  NativeChatTurnEnding,
  NativeChatTurnPlace
} from '../../../src/shared/native-chat-turn-layout'
import { MobileNativeChatNoticeRow } from './MobileNativeChatNoticeRow'
import { MobileNativeChatSkillUseRow } from './MobileNativeChatSkillUseRow'
import type { AgentJournalSkillUseItem } from '../../../src/shared/agent-session-skill-use-item'
import { MobileNativeChatMentionRow } from './MobileNativeChatMentionRow'
import type { AgentJournalMentionItem } from '../../../src/shared/agent-session-mention-item'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'
import { MobileNativeChatUserMessageFold } from './MobileNativeChatUserMessageFold'
import { MobileNativeChatMessageTime } from './MobileNativeChatMessageTime'
import { MobileNativeChatAwaitingInputRow } from './MobileNativeChatAwaitingInputRow'
import { MobileNativeChatResolutionReceipt } from './MobileNativeChatResolutionReceipt'
import {
  nativeChatAskRunBlocks,
  nativeChatAskRunSubject
} from '../../../src/shared/native-chat-ask-row'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import { MobileNativeChatSubagentGroup } from './MobileNativeChatSubagentGroup'
import { ToolRun } from './MobileNativeChatToolRun'
import type { NativeChatTurnStatus } from './use-mobile-native-chat-turn-status'
import { styles } from './mobile-native-chat-message-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  agentMessageAttribution,
  agentMessageLead,
  agentMessageProse
} from './mobile-agent-message-attribution'
import { MobileNativeChatVisualContext } from './mobile-native-chat-visual-context'
import { MobileNativeChatClaimContext } from './mobile-native-chat-claim-context'
import { useMobileNativeChatFullMessage } from './MobileNativeChatFullContent'
import { MobileNativeChatPacedProse } from './MobileNativeChatPacedProse'
import { Prose } from './MobileNativeChatProse'
import { MobileNativeChatConsultRow } from './MobileNativeChatConsultRow'
import type { VisualRenderItem } from '../../../src/shared/view-spec/visual-item-spec'
import { MobileDecisionCard } from './decisions/MobileDecisionCard'
import type { MobileConsultRow } from './mobile-native-chat-consult-items'
import { AVATAR_HOST_NOTE_PRESENTATION } from '../avatar/avatar-refresh-transcript'
import { splitUserScreenContext } from '../avatar/avatar-screen-context'
import { MobileNativeChatTurnChangesCard } from './MobileNativeChatTurnChangesCard'
import type { MobileTurnChanges } from './mobile-native-chat-turn-changes'

function MobileNativeChatMessageImpl({
  message: rowMessage,
  rowKey,
  runOwner,
  mayStillGrow = false,
  previousTodoWrite,
  previousUpdatePlan,
  fontScale = 1,
  onOpenFile,
  turnStatus,
  turnEnding,
  turnCopyText,
  turnExpanded,
  turnKey,
  turnStubLabel,
  place,
  onToggleTurn,
  activeTurnIsWorking,
  trailingRun,
  workRun,
  joinsWorkRun = false,
  foldedAway = false,
  openReasoning,
  structuredActivityUi = false,
  reasoningIsLive = false,
  reasoningExpanded,
  onToggleReasoning,
  unsentNotice,
  receipt,
  awaiting,
  skillUse,
  mention,
  consultRow,
  decision,
  turnChanges,
  subagentGroupsOpen,
  onToggleSubagentGroup,
  userMessageOpen,
  onToggleUserMessage
}: {
  message: NativeChatMessage
  /** The row's place on the page, kept while older messages join it; tags the row. */
  rowKey?: string
  runOwner?: string
  /** The newest assistant row of a live turn with no prompt open: its last text may still grow. */
  mayStillGrow?: boolean
  /** The last plan each task-list tool wrote before this row, so an update reads as its changes. */
  previousTodoWrite?: NativeChatToolCallBlock
  previousUpdatePlan?: NativeChatToolCallBlock
  /** Multiplies all chat text sizes for pinch-to-zoom (1 = no change). */
  fontScale?: number
  onOpenFile?: (relativePath: string) => void
  /** The turn's recorded timing, which its footer reads. */
  turnStatus?: NativeChatTurnStatus | null
  /** Set on the turn's last drawn row: the footer draws under it. */
  turnEnding?: NativeChatTurnEnding
  /** The answer the footer's Copy writes. */
  turnCopyText?: string
  /** Whether the reader has opened the turn's folded rail. */
  turnExpanded?: boolean
  /** Set only on the row that draws the turn's stub. */
  turnKey?: string
  turnStubLabel?: string
  /** Where the row sits in its turn: rail rows draw as interim work. */
  place?: NativeChatTurnPlace
  /** Stable across renders; the row supplies its own key when tapped. */
  onToggleTurn?: (turnKey: string) => void
  /** Session-level working state for this message's turn; gates the live tool row. */
  activeTurnIsWorking?: boolean
  /** Whether this row is the live turn's frontier, the last where the agent spoke or acted. */
  trailingRun?: boolean
  /** Set on the first row of a work run: every member, which this row draws as one run. */
  workRun?: readonly NativeChatMessage[]
  /** A later member of a work run, which its first row draws. */
  joinsWorkRun?: boolean
  /** Rail row folded behind its turn's stub. */
  foldedAway?: boolean
  /** The reasoning disclosures the reader opened, for thoughts drawn inside the work run. */
  openReasoning?: ReadonlySet<string>
  /** Structured lane only: live tool progress plus the turn-status disclosure. */
  structuredActivityUi?: boolean
  /** This open reasoning block is disclosed by the live activity line, so its row draws nothing. */
  reasoningIsLive?: boolean
  /** The transcript-held disclosure of a reasoning row; one stable handler takes its key. */
  reasoningExpanded?: boolean
  onToggleReasoning?: (key: string) => void
  /** Why the host did not deliver this message, when it is drawn as not sent. */
  unsentNotice?: string
  receipt?: NativeChatResolvedPrompt
  awaiting?: boolean
  /** Set when this system row records a skill running: it draws as the Used skill row. */
  skillUse?: AgentJournalSkillUseItem
  /** Set when this system row is a ping this chat sent, or a reply to one the person sent. */
  mention?: AgentJournalMentionItem
  /** Set when this system row records a consult: a peer card, a debate round or an Open marker. */
  consultRow?: MobileConsultRow
  /** Set when this system row is a decision the agent asked for: it draws as the card. */
  decision?: VisualRenderItem
  /** Set when this system row is a turn's reviewable changes: it draws as their card. */
  turnChanges?: MobileTurnChanges
  /** The roster groups the reader opened, held by the transcript; only a roster row gets it. */
  subagentGroupsOpen?: ReadonlySet<string>
  onToggleSubagentGroup?: (groupId: string) => void
  userMessageOpen?: boolean
  onToggleUserMessage?: (messageId: string) => void
}): React.JSX.Element {
  useMobileColorScheme()
  // Your message to the avatar carries what you were looking at; it draws as a line, never as JSON.
  const screenContextSplit = useMemo(() => splitUserScreenContext(rowMessage), [rowMessage])
  const {
    shown: message,
    showFull,
    recovery
  } = useMobileNativeChatFullMessage(screenContextSplit.message)
  // Another agent's message is set apart from the person's bubble, left-aligned and named.
  const attribution = agentMessageAttribution(agentMessageLead(message.from), message.from)
  // Quirky's own note to the avatar opens a turn, but nobody wrote it: no bubble and no actions.
  const isHostNote =
    nativeChatNoticeBlock(message.blocks)?.presentation === AVATAR_HOST_NOTE_PRESENTATION
  const isUser = message.role === 'user' && attribution === null && !isHostNote
  const isReasoning = message.role === 'reasoning'
  // Separate the agent's words from its tool activity: prose renders first, the
  // tool calls fold into a collapsible run beneath. The user's own messages get
  // an inverted (filled accent) bubble so they stand apart from agent prose.
  const { prose, tools: blocksOfTools } = splitNativeChatBlocks(message.blocks)
  const { asks, unansweredAsks, work: ownTools } = nativeChatAskRunBlocks(blocksOfTools)
  const { openActions: openSheet } = useContext(MobileNativeChatRowOverlaysContext)
  // A work run draws every member's calls as this row's one run, its thoughts among them.
  const run = useMemo(() => (workRun ? nativeChatWorkRunEntries(workRun) : null), [workRun])
  const tools = run?.blocks ?? ownTools
  const asides = useMemo(() => {
    if (!run) {
      return undefined
    }
    const thought = (thoughtMessage: NativeChatMessage): React.JSX.Element => (
      // Keyed by the thought, so it stays mounted as calls arrive after it.
      <MobileNativeChatGroupedThought
        key={`thought:${thoughtMessage.id}`}
        message={thoughtMessage}
        fontScale={fontScale}
        live={activeTurnIsWorking === true}
        expanded={openReasoning?.has(nativeChatReasoningDisclosureKey(thoughtMessage.id)) === true}
        onToggle={onToggleReasoning}
        onOpenFile={onOpenFile}
        // Its own actions, as a standalone thought's: the run's row is another message.
        onLongPress={INLINE_TEXT_SELECTION ? undefined : () => openSheet(thoughtMessage)}
      />
    )
    const before = new Map<NativeChatBlock, React.JSX.Element[]>()
    for (const [block, thoughts] of run.thoughtsBefore) {
      before.set(block, thoughts.map(thought))
    }
    return { before, after: run.thoughtsAfter.map(thought) }
  }, [run, fontScale, activeTurnIsWorking, openReasoning, onToggleReasoning, onOpenFile, openSheet])
  // A roster draws as its group row, which replaces its frozen sentence. A thought heading a
  // run draws inside the run, so its words are not this row's prose.
  const drawnProse = isReasoning
    ? []
    : withoutSubagentGroupTwins(agentMessageProse(prose, message.from))
  // The agent did not write a system row or a note: its words draw as a notice or a faint aside.
  const isSystem = message.role === 'system' || isHostNote
  const showToolRun = tools.length > 0
  const askPending = structuredActivityUi
    ? selectActiveToolCall(unansweredAsks, { activeTurnIsWorking }) !== null
    : unansweredAsks.length > 0
  const askRow =
    asks.length > 0 ? (
      <MobileNativeChatAwaitingInputRow
        subject={nativeChatAskRunSubject(asks)}
        pending={askPending}
        fontScale={fontScale}
        listsQuestions={false}
      />
    ) : null
  // A ref keeps the memoized Markdown context stable as the message streams.
  const pressedMessage = useRef(message)
  useLayoutEffect(() => {
    pressedMessage.current = message
  }, [message])
  const openActions = useCallback(() => openSheet(pressedMessage.current), [openSheet])
  const onLongPress = INLINE_TEXT_SELECTION || isHostNote ? undefined : openActions
  const renderVisual = useContext(MobileNativeChatVisualContext) ?? undefined
  const claimRenders = useContext(MobileNativeChatClaimContext)
  const renderClaim = message.role === 'assistant' ? claimRenders?.(message.id) : undefined
  // Structured replies grow in place: only the last block of the newest row may still be typing.
  const growingBlock =
    message.role === 'assistant' && mayStillGrow && activeTurnIsWorking === true
      ? message.blocks.at(-1)
      : undefined

  const onRail = place === 'rail'
  const stubRow =
    turnStubLabel !== undefined && turnKey && onToggleTurn ? (
      <MobileNativeChatTurnStub
        label={turnStubLabel}
        expanded={turnExpanded ?? false}
        onToggle={() => onToggleTurn(turnKey)}
      />
    ) : null
  const footerRow =
    turnEnding !== undefined ? (
      <MobileNativeChatTurnStatus
        startedAt={turnStatus?.startedAt ?? null}
        workedSeconds={turnStatus?.workedSeconds}
        ending={turnEnding}
        copy={
          turnCopyText ? (
            <MobileSourceCopyButton text={turnCopyText} accessibilityLabel="Copy answer" />
          ) : null
        }
      />
    ) : null
  // A receipt outlives the fold, as on desktop: it is the record of what the reader answered.
  if (joinsWorkRun || (foldedAway && !receipt)) {
    return (
      <>
        {stubRow}
        {footerRow}
      </>
    )
  }
  if (receipt) {
    return (
      <>
        <View style={styles.row} testID={mobileNativeChatRowId(rowKey ?? message.id)}>
          <MobileNativeChatResolutionReceipt
            body={receipt}
            awaiting={awaiting}
            fontScale={fontScale}
          />
        </View>
        {footerRow}
      </>
    )
  }
  const submitted = isUser ? deriveNativeChatRowContent(message.blocks).markdown.trim() : ''
  if (submitted.startsWith('<!-- quirky-workflow -->')) {
    return (
      <>
        <View style={styles.row}>
          <WorkflowMarkdown text={submitted.split('\n', 2)[1] ?? ''} />
        </View>
        {footerRow}
      </>
    )
  }
  // A run that opens on a thought draws as the run, the thought inside it.
  if (isReasoning && !workRun) {
    // The same text the live line's selector reads, so the two agree on whether there is any.
    const markdown = deriveNativeChatRowContent(message.blocks).markdown
    // Blank, or disclosed by the live activity line: nothing draws, not even an empty row.
    const draws = markdown.trim().length > 0 && !reasoningIsLive
    const thought = (
      <>
        <MobileNativeChatReasoningRow
          message={message}
          markdown={markdown}
          fontScale={fontScale}
          live={activeTurnIsWorking === true}
          expanded={reasoningExpanded}
          onToggle={onToggleReasoning}
          onOpenFile={onOpenFile}
          onLongPress={onLongPress}
        />
        {showFull}
      </>
    )
    return (
      <>
        {stubRow}
        {draws ? (
          <View
            style={onRail ? styles.railRow : styles.row}
            testID={mobileNativeChatRowId(rowKey ?? message.id)}
          >
            {onRail ? <View style={styles.rail}>{thought}</View> : thought}
          </View>
        ) : null}
        {footerRow}
      </>
    )
  }
  const isChatTurn = !isHostNote && (message.role === 'user' || message.role === 'assistant')
  const copyText = isChatTurn ? nativeChatMessagePlainText(message) : ''
  const proseRow = (block: NativeChatBlock, index: number, text: string, revealing = false) =>
    isSubagentGroupBlock(block) && isRenderableSubagentGroup(block) ? (
      <MobileNativeChatSubagentGroup
        key={`subagent-group:${block.groupId}`}
        block={block}
        open={subagentGroupsOpen?.has(block.groupId) === true}
        onToggle={onToggleSubagentGroup}
      />
    ) : isSystem ? null : (
      <Prose
        key={index}
        block={block}
        userMessage={isUser}
        tone={onRail ? 'rail' : undefined}
        fontScale={fontScale}
        onOpenFile={onOpenFile}
        onLongPress={onLongPress}
        renderVisual={message.role === 'assistant' ? renderVisual : undefined}
        renderClaim={renderClaim}
        text={text}
        growing={block === growingBlock}
        revealing={revealing}
      />
    )
  const proseRows = (blocks: NativeChatBlock[]) =>
    blocks.map((block, index) => proseRow(block, index, isTextBlock(block) ? block.text : ''))
  const pacedProse = (
    <MobileNativeChatPacedProse
      rowKey={message.id}
      blocks={drawnProse}
      growingBlock={growingBlock}
      paced={message.role === 'assistant'}
    >
      {(block, index, shown) => proseRow(block, index, shown.text, shown.revealing)}
    </MobileNativeChatPacedProse>
  )
  const rowBody = (
    <>
      <Content
        onLongPress={onLongPress}
        style={[
          styles.content,
          isUser && styles.userBubble,
          attribution !== null && styles.agentMessage
        ]}
      >
        {attribution !== null ? (
          <Text selectable={INLINE_TEXT_SELECTION} style={styles.agentAttribution}>
            {attribution}
          </Text>
        ) : null}
        {/* A roster is not tool activity, so it stays out of the settled-tools collapse. */}
        {isSystem && turnChanges ? (
          <MobileNativeChatTurnChangesCard
            changes={turnChanges}
            disclosureKey={`turn-changes:${message.id}`}
            fontScale={fontScale}
          />
        ) : isSystem && decision ? (
          <MobileDecisionCard item={decision} fontScale={fontScale} />
        ) : isSystem && consultRow ? (
          <MobileNativeChatConsultRow
            message={message}
            row={consultRow}
            fontScale={fontScale}
            onOpenFile={onOpenFile}
          />
        ) : isSystem && skillUse ? (
          <MobileNativeChatSkillUseRow use={skillUse} fontScale={fontScale} />
        ) : isSystem && mention ? (
          <MobileNativeChatMentionRow
            mention={mention}
            fontScale={fontScale}
            onOpenFile={onOpenFile}
            onLongPress={onLongPress}
          />
        ) : isSystem ? (
          <MobileNativeChatNoticeRow
            blocks={drawnProse}
            fontScale={fontScale}
            onOpenFile={onOpenFile}
            onLongPress={onLongPress}
          />
        ) : null}
        {isUser ? (
          // As desktop: the pictures, then the words, folded by desktop's rule on the same text.
          <>
            {screenContextSplit.context ? (
              <Text style={styles.userScreenContext} numberOfLines={1}>
                {`Seeing ${screenContextSplit.context.label}`}
              </Text>
            ) : null}
            {proseRows(drawnProse.filter(isImageRefBlock))}
            <MobileNativeChatUserMessageFold
              text={deriveNativeChatRowContent(message.blocks).markdown}
              fontScale={fontScale}
              open={userMessageOpen === true}
              onToggle={() => onToggleUserMessage?.(message.id)}
              recovery={recovery}
              status={showFull}
            >
              {proseRows(drawnProse.filter((block) => !isImageRefBlock(block)))}
            </MobileNativeChatUserMessageFold>
          </>
        ) : (
          <View
            {...(message.role === 'assistant' && !mayStillGrow
              ? { dataSet: { chatQuotable: 'true' } }
              : {})}
          >
            {pacedProse}
          </View>
        )}
        {isUser ? null : showFull}
        {askRow}
        {showToolRun ? (
          <ToolRun
            blocks={tools}
            disclosureId={runOwner ?? rowKey ?? message.id}
            asides={asides}
            activeTurnIsWorking={structuredActivityUi ? activeTurnIsWorking : undefined}
            trailing={trailingRun}
            awaitingAnswer={askPending}
            previousTodoWrite={previousTodoWrite}
            previousUpdatePlan={previousUpdatePlan}
            fontScale={fontScale}
            onOpenFile={onOpenFile}
          />
        ) : null}
      </Content>
      {unsentNotice ? <Text style={styles.unsentNotice}>{unsentNotice}</Text> : null}
      {/* Always shown, so the row never shifts when copy appears. */}
      {isChatTurn ? (
        <View style={styles.meta}>
          {copyText.length > 0 ? (
            <MobileSourceCopyButton
              key={message.id}
              text={copyText}
              accessibilityLabel="Copy message"
            />
          ) : null}
          <MobileNativeChatMessageTime timestamp={message.timestamp} fontScale={fontScale} />
        </View>
      ) : null}
    </>
  )
  return (
    <>
      {stubRow}
      <View
        style={[onRail ? styles.railRow : styles.row, isUser && styles.rowUser]}
        testID={mobileNativeChatRowId(rowKey ?? message.id)}
      >
        {onRail ? <View style={styles.rail}>{rowBody}</View> : rowBody}
      </View>
      {footerRow}
    </>
  )
}

export const MobileNativeChatMessage = memo(MobileNativeChatMessageImpl)
