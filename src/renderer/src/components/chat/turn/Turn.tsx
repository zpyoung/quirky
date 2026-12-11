import { useCallback } from 'react'
import {
  readAvatarHostBriefing,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem
} from '../../../../../shared/agent-session-journal-types'
import type { AgentTurnOutcome } from '../../../../../shared/agent-turn-outcome'
import {
  nativeChatTurnFolded,
  nativeChatTurnLayout,
  nativeChatTurnLifecycle,
  type NativeChatTurnPlace
} from '../../../../../shared/native-chat-turn-layout'
import { Badge } from '@/components/ui/badge'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { Button } from '@/components/ui/button'
import { GitFork } from 'lucide-react'
import {
  readStructuredAgentSessionItem,
  supportsStructuredAgentSessionItemDetail
} from '@/runtime/structured-agent-session-client'
import { translate } from '@/i18n/i18n'
import { WorkstreamActivityRow } from '../../fork-workstreams/WorkstreamActivityRow'
import {
  WorkstreamDecisionBatchRow,
  WorkstreamSettledForYouRow
} from '../../fork-workstreams/WorkstreamDecisionBatchRow'
import { readAgentMessageSource } from '../../../../../shared/agent-session-message-source'
import { parseBrainstormEventTurn } from '../../../../../shared/agent-session-brainstorm/brainstorm-events'
import { NativeChatRewindAction } from '../../native-chat/NativeChatRewindAction'
import { AvatarBlockView, isAvatarBlock } from '../../avatar/blocks/AvatarBlockView'
import { brainstormEventSummary } from '../brainstorm/brainstorm-event-summary'
import { BrainstormStepBlock } from '../brainstorm/BrainstormStepBlock'
import { AgentsCard } from '../cards/AgentsCard'
import { ChangesCard } from '../cards/ChangesCard'
import { FileChange } from '../cards/FileChange'
import { TestResults } from '../cards/TestResults'
import { ChatReviewCard } from '../cards/ChatReviewCard'
import { readChatReviewNotice } from '../../../../../shared/native-chat-review'
import type { NativeChatTextBlock } from '../../../../../shared/native-chat-types'
import { ChatCompactionMarker } from './ChatCompactionMarker'
import type { ChatBlock, ChatTurn, ChatTurnEnd } from '../chat-turns'
import { chatBlockRowKind } from '../chat-block-row-kind'
import { Activity } from './Activity'
import { AskRow } from './AskRow'
import { useChatTurnEnv } from './chat-turn-env'
import { ErrorRow } from './ErrorRow'
import { ForkRow } from './ForkRow'
import { DebateRoundRow } from './DebateRoundRow'
import { turnMessageAttribution } from './turn-message-attribution'
import { ModeMarkerRow } from './ModeMarkerRow'
import { OpenPointRow } from './OpenPointRow'
import { PeerCardRow } from './PeerCardRow'
import { PlanChip } from './PlanChip'
import { Prose } from './Prose'
import { ReasoningRow } from './ReasoningRow'
import { SkillUseRow } from './SkillUseRow'
import { MentionRow } from './MentionRow'
import { PingTurnMessage } from './PingTurnMessage'
import { readNativeChatPingTurn } from '../../../../../shared/native-chat-ping-turn'
import { SwitchRow } from './SwitchRow'
import { TurnActionsMenu } from './TurnActionsMenu'
import { TurnBlockFrame } from './TurnBlockFrame'
import { TurnFooter } from './TurnFooter'
import { TurnStub } from './TurnStub'
import { VisualBlock } from './VisualBlock'
import { parseScreenContextEnvelope } from '../../../../../shared/avatar/avatar-envelopes'
import { AvatarContextChip } from '../../avatar/AvatarContextChip'
import { readNativeChatReply } from '../../../../../shared/native-chat-reply'
import { ChatReplyAction } from './ChatReply'
import { ChatUserAttachments } from './ChatUserAttachments'

const timeOf = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function userText(message: AgentJournalMessageItem): string {
  return message.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n\n')
}

function userCopyText(message: AgentJournalMessageItem): string {
  const text = userText(message)
  return (
    readNativeChatPingTurn({ from: message.from, text })?.text ??
    parseScreenContextEnvelope(text).rest
  )
}

/** The turn as plain text for Copy: the owner's message (a ping's own words), then the agent's prose. */
function turnCopyText(turn: ChatTurn): string {
  const user = turn.user?.body.kind === 'message' ? userCopyText(turn.user.body) : ''
  const prose = turn.blocks.flatMap((block) => (block.type === 'prose' ? [block.text] : []))
  return [user, ...prose].filter((part) => part !== '').join('\n\n')
}

function UserMessage({ turn }: { turn: ChatTurn }): React.JSX.Element | null {
  const { rewind, onReply } = useChatTurnEnv()
  const user = turn.user
  if (!user || user.body.kind !== 'message') {
    return null
  }
  const briefing = readAvatarHostBriefing(user.body)
  if (briefing) {
    return (
      <p data-chat-row="avatar-host-briefing" className="text-xs text-chat-foreground-faint">
        {briefing === 'startup'
          ? translate('components.avatar.blocks.startupBriefing', 'Startup briefing from Quirky')
          : translate('components.avatar.blocks.refreshBriefing', 'Refresh briefing from Quirky')}
      </p>
    )
  }
  const sent = userText(user.body)
  const ping = readNativeChatPingTurn({ from: user.body.from, text: sent })
  if (ping) {
    return <PingTurnMessage ping={ping} />
  }
  const brainstormEvent = parseBrainstormEventTurn(sent)
  if (brainstormEvent) {
    return (
      <div data-chat-row="brainstorm-event" className="text-xs text-chat-foreground-faint">
        {brainstormEventSummary(brainstormEvent)}
      </div>
    )
  }
  const canRewind =
    rewind !== undefined && (!rewind.eligibleItemIds || rewind.eligibleItemIds.has(user.itemId))
  const { ctx: screen, rest: text } = parseScreenContextEnvelope(sent)
  const attribution = turnMessageAttribution(readAgentMessageSource(user.body.from))
  const quote = readNativeChatReply(text)
  const ownText = quote?.text ?? text
  return (
    <div
      className={`group/user flex flex-col gap-1 ${attribution === null ? 'items-end' : 'items-start'}`}
      data-chat-row="user"
      data-chat-reply-item={user.itemId}
    >
      {screen ? <AvatarContextChip context={screen} /> : null}
      {attribution !== null ? (
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{attribution}</p>
      ) : null}
      <div
        aria-label={attribution ?? translate('components.chat.turn.yourMessage', 'Your message')}
        className={`max-w-[80%] rounded-lg border border-border px-3 py-2 text-sm text-foreground [overflow-wrap:anywhere] ${attribution === null ? 'bg-accent' : 'bg-card'}`}
      >
        {quote ? (
          <p
            className="mb-1 truncate border-l border-border pl-2 text-xs text-muted-foreground"
            title={quote.excerpt}
          >
            {translate('components.chat.reply.sentQuote', 'Replied to: {{quote}}', {
              quote: quote.excerpt
            })}
          </p>
        ) : null}
        <ChatUserAttachments text={ownText} blocks={user.body.blocks} />
      </div>
      {turn.switched || canRewind || (onReply && ownText.trim()) ? (
        <div className="flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover/user:opacity-100 has-[[aria-expanded=true]]:opacity-100">
          <ChatReplyAction
            itemId={user.itemId}
            text={ownText}
            author={attribution}
            onReply={onReply}
          />
          {turn.switched ? (
            <TurnActionsMenu turn={turn} copyText={turnCopyText(turn)} />
          ) : canRewind ? (
            <NativeChatRewindAction itemId={user.itemId} rewind={rewind} />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function BlockView({
  block,
  place,
  turnEnded,
  turnId,
  agent
}: {
  block: ChatBlock
  place: NativeChatTurnPlace
  turnEnded: boolean
  turnId: string | null
  agent: string
}): React.JSX.Element | null {
  const { roster, watchAgentsCard, sessionId, target, fork, onReply } = useChatTurnEnv()
  const readFullItem = useCallback(
    async (itemId: string): Promise<AgentJournalRenderItem | null> =>
      (await supportsStructuredAgentSessionItemDetail(target))
        ? readStructuredAgentSessionItem(target, sessionId, itemId)
        : null,
    [sessionId, target]
  )
  switch (block.type) {
    case 'prose':
      return (
        <div className="group/reply" data-chat-reply-item={block.itemId}>
          <Prose
            text={block.text}
            streaming={block.streaming}
            tone={place === 'rail' ? 'rail' : 'answer'}
            turnId={turnId}
          />
          {fork?.responses.has(block.itemId) ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-chat-foreground-faint"
              disabled={fork.unavailable !== null || fork.pending}
              title={fork.unavailable ?? undefined}
              onClick={() => void fork.run({ throughItemId: block.itemId })}
            >
              <GitFork aria-hidden="true" />
              {translate('components.chat.fork.fromResponse', 'Fork from this response')}
            </Button>
          ) : null}
          {onReply && !block.streaming && block.text.trim() ? (
            <div className="opacity-0 transition-opacity focus-within:opacity-100 group-hover/reply:opacity-100">
              <ChatReplyAction
                itemId={block.itemId}
                author={structuredAgentLabel(agent)}
                text={block.text}
                onReply={onReply}
              />
            </div>
          ) : null}
        </div>
      )
    case 'reasoning':
      return (
        <ReasoningRow
          text={block.text}
          streaming={block.streaming}
          {...(block.durationMs === undefined ? {} : { durationMs: block.durationMs })}
        />
      )
    case 'activity':
      return <Activity calls={block.calls} turnEnded={turnEnded} inRail={place === 'rail'} />
    case 'file-change':
      return <FileChange item={block.item} />
    case 'test-result':
      return <TestResults item={block.item} />
    case 'changes':
      return <ChangesCard item={block.item} />
    case 'ask':
      return <AskRow item={block.item} />
    case 'plan':
      return <PlanChip item={block.item} />
    case 'visual':
      return <VisualBlock item={block.item} />
    case 'brainstorm-step':
      return <BrainstormStepBlock item={block.item} />
    case 'agents':
      return <AgentsCard agentIds={block.agentIds} roster={roster} watch={watchAgentsCard} />
    case 'mode':
      return <ModeMarkerRow item={block.item} />
    case 'fork':
      return <ForkRow item={block.item} />
    case 'switch':
      return <SwitchRow item={block.item} readFullItem={readFullItem} />
    case 'skill-use':
      return <SkillUseRow item={block.item} sessionId={sessionId} target={target} />
    case 'mention':
      return <MentionRow item={block.item} />
    case 'peer-card':
      return <PeerCardRow item={block.item} continueToLead={block.continueToLead} />
    case 'debate-round':
      return <DebateRoundRow item={block.item} latest={block.latest} />
    case 'open-point':
      return <OpenPointRow item={block.item} />
    case 'error':
      return <ErrorRow item={block.item} />
    case 'workstream-activity':
      return <WorkstreamActivityRow entry={block.entry} />
    case 'workstream-decision-batch':
      return (
        <WorkstreamDecisionBatchRow workstreamId={block.workstreamId} batchId={block.batchId} />
      )
    case 'workstream-settled-for-you':
      return (
        <WorkstreamSettledForYouRow
          workstreamId={block.workstreamId}
          decisionId={block.decisionId}
        />
      )
    case 'avatar-day':
    case 'avatar-action':
    case 'avatar-batch':
    case 'avatar-bot-draft':
    case 'avatar-settled':
    case 'avatar-refreshed':
    case 'avatar-rule-suggestion':
    case 'avatar-rule-confirm':
      return <AvatarBlockView block={block} />
    case 'status': {
      const review = block.item.body.kind === 'status' && readChatReviewNotice(block.item.body)
      if (review) {
        return <ChatReviewCard notice={review} />
      }
      const body = block.item.body
      const marker =
        body.kind === 'status'
          ? body
          : body.blocks.find(
              (candidate): candidate is NativeChatTextBlock =>
                candidate.type === 'text' && candidate.presentation === 'compaction'
            )
      if (marker?.presentation === 'compaction') {
        return <ChatCompactionMarker compaction={marker.compaction} />
      }
      return (
        <div className="text-xs text-chat-foreground-faint">
          {block.item.body.kind === 'status'
            ? block.item.body.text
            : block.item.body.kind === 'message'
              ? userText(block.item.body)
              : null}
        </div>
      )
    }
  }
}

function blockKey(block: ChatBlock, index: number): string {
  switch (block.type) {
    case 'prose':
    case 'reasoning':
      return block.itemId
    case 'activity':
      return `activity-${block.calls[0]?.itemId ?? index}`
    case 'agents':
      return `agents-${index}`
    case 'workstream-activity':
      return `workstream-activity-${block.entry.at}-${block.entry.kind}-${index}`
    case 'workstream-decision-batch':
      return `workstream-decision-batch-${block.workstreamId}-${block.batchId}`
    case 'workstream-settled-for-you':
      return `workstream-settled-for-you-${block.workstreamId}-${block.decisionId}`
    case 'avatar-day':
      return `avatar-day-${block.dayStart}`
    case 'avatar-action':
    case 'avatar-settled':
      return `avatar-log-${block.entry.id}`
    case 'avatar-batch':
      return `avatar-batch-${block.batchId}`
    case 'avatar-bot-draft':
      return `avatar-bot-draft-${block.draft.id}`
    case 'avatar-refreshed':
      return `avatar-refreshed-${block.itemId}`
    case 'avatar-rule-suggestion':
    case 'avatar-rule-confirm':
      return `${block.type}-${block.rule.id}`
    case 'ask':
    case 'changes':
    case 'error':
    case 'file-change':
    case 'fork':
    case 'mode':
    case 'plan':
    case 'mention':
    case 'skill-use':
    case 'status':
    case 'switch':
    case 'test-result':
    case 'visual':
    case 'brainstorm-step':
    case 'peer-card':
    case 'debate-round':
    case 'open-point':
      return block.item.itemId
  }
}

/** Which harness made the turn, once the chat has more than one; earlier ones say so. */
function TurnHarness({ turn }: { turn: ChatTurn }): React.JSX.Element {
  return (
    <div
      className="flex items-center gap-2 text-xs text-chat-foreground-faint"
      data-turn-harness={turn.agent}
    >
      <span>{structuredAgentLabel(turn.agent)}</span>
      {turn.beforeSwitch ? (
        <Badge variant="outline">
          {translate('components.chat.turn.beforeSwitch', 'before switch')}
        </Badge>
      ) : null}
    </div>
  )
}

/** "Opus is waiting for 2 peers" while peer cards in this turn still run; derived, never stored. */
function PeersWaitingLine({ turn }: { turn: ChatTurn }): React.JSX.Element | null {
  const running = turn.blocks.filter(
    (block) => block.type === 'peer-card' && block.item.body.state === 'running'
  ).length
  if (running === 0) {
    return null
  }
  return (
    <p role="status" data-chat-row="peers-waiting" className="text-xs text-chat-foreground-faint">
      {running === 1
        ? translate('components.chat.turn.peerWaiting', '{{agent}} is waiting for 1 peer', {
            agent: structuredAgentLabel(turn.agent)
          })
        : translate('components.chat.turn.peersWaiting', '{{agent}} is waiting for {{n}} peers', {
            agent: structuredAgentLabel(turn.agent),
            n: running
          })}
    </p>
  )
}

const VERDICT_OF_END: Record<ChatTurnEnd['state'], AgentTurnOutcome> = {
  done: 'success',
  stopped: 'cancellation',
  failed: 'failure',
  interrupted: 'interruption'
}

/**
 * One turn: a separator, the owner's message, then the agent's blocks in order and a footer for
 * how it ended. Interim work sits on a rail and folds into a stub once the turn has an answer and
 * is no longer the latest; the answer and cards stay in view.
 */
export function Turn({
  turn,
  index,
  isLatest,
  isWorking,
  avatar = false,
  expanded,
  onToggle
}: {
  turn: ChatTurn
  index: number
  isLatest: boolean
  isWorking: boolean
  avatar?: boolean
  expanded: boolean
  onToggle: (turnKey: string) => void
}): React.JSX.Element {
  const end = turn.end
  const leadCount = turn.blocks.findIndex((block) => block.type !== 'avatar-day')
  const leading = leadCount === -1 ? turn.blocks : turn.blocks.slice(0, leadCount)
  const blocks = leadCount === -1 ? [] : turn.blocks.slice(leadCount)
  const layout = nativeChatTurnLayout({
    rows: blocks.map(chatBlockRowKind),
    lifecycle: nativeChatTurnLifecycle({
      record:
        end !== null
          ? { state: 'settled', verdict: VERDICT_OF_END[end.state] }
          : turn.recordRunning
            ? { state: 'running' }
            : null,
      isLatest,
      sessionWorking: isWorking
    })
  })
  const folded = nativeChatTurnFolded({ layout, isLatest, expanded })
  const stubbed = layout.foldable && !isLatest
  const firstRailIndex = layout.places.indexOf('rail')

  const answerMarkdown =
    !avatar &&
    (layout.ending === 'answer' || layout.ending === 'stopped' || layout.ending === 'interrupted')
      ? blocks
          .flatMap((block, blockIndex) =>
            block.type === 'prose' && layout.places[blockIndex] === 'answer' ? [block.text] : []
          )
          .join('\n\n')
      : ''
  const showFooter =
    !avatar ||
    layout.ending === 'failed' ||
    layout.ending === 'stopped' ||
    layout.ending === 'interrupted'

  const frames = blocks.flatMap((block, blockIndex) => {
    const place = layout.places[blockIndex] ?? 'card'
    const frame = (
      <TurnBlockFrame
        key={blockKey(block, blockIndex)}
        place={place}
        hidden={folded && place === 'rail'}
      >
        <BlockView
          block={block}
          place={place}
          turnEnded={end !== null}
          turnId={turn.turnId}
          agent={turn.agent}
        />
      </TurnBlockFrame>
    )
    return stubbed && blockIndex === firstRailIndex
      ? [
          <TurnStub
            key="turn-stub"
            stub={layout.stub}
            expanded={!folded}
            onToggle={() => onToggle(turn.key)}
          />,
          frame
        ]
      : [frame]
  })

  return (
    <section
      className="flex min-w-0 flex-col gap-2"
      aria-label={
        avatar
          ? undefined
          : translate('components.chat.turn.turnAria', 'Turn {{number}}', { number: index + 1 })
      }
      data-turn-key={turn.key}
    >
      {leading.map((block, blockIndex) =>
        isAvatarBlock(block) ? (
          <AvatarBlockView key={blockKey(block, blockIndex)} block={block} />
        ) : null
      )}
      {!avatar ? (
        <div
          aria-hidden="true"
          className="my-1.5 flex items-center gap-2 text-2xs uppercase tracking-wide text-chat-foreground-faint"
        >
          <span className="h-px flex-1 bg-border" />
          <span>
            {translate('components.chat.turn.turnHeading', 'Turn {{number}} · {{time}}', {
              number: index + 1,
              time: timeOf(turn.at)
            })}
          </span>
          <span className="h-px flex-1 bg-border" />
        </div>
      ) : null}
      {turn.switched ? <TurnHarness turn={turn} /> : null}
      <UserMessage turn={turn} />
      {frames.length > 0 && <div className="-my-1 flex min-w-0 flex-col">{frames}</div>}
      <PeersWaitingLine turn={turn} />
      {showFooter ? (
        <TurnFooter
          ending={layout.ending}
          startedAt={turn.startedAt}
          durationMs={avatar ? undefined : end?.durationMs}
          copyText={answerMarkdown || null}
        />
      ) : null}
    </section>
  )
}
