import { Fragment, useCallback } from 'react'
import {
  readAvatarHostBriefing,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem
} from '../../../../../shared/agent-session-journal-types'
import type { AgentTurnOutcome } from '../../../../../shared/agent-turn-outcome'
import {
  nativeChatTurnLayout,
  nativeChatTurnLifecycle
} from '../../../../../shared/native-chat-turn-layout'
import type { NativeChatTranscriptRow } from '../../../../../shared/native-chat-transcript-plan'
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
import { AvatarBlockView } from '../../avatar/blocks/AvatarBlockView'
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
import type { ChatTranscriptSource } from '../chat-transcript-plan'
import { chatBlockRowKind } from '../chat-block-row-kind'
import { WorkRun } from './Activity'
import type { NativeChatWorkDetail } from '../../../../../shared/native-chat-appearance-settings'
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
import { ChatTimeStamp } from './ChatTimeStamp'
import { VisualBlock } from './VisualBlock'
import { parseScreenContextEnvelope } from '../../../../../shared/avatar/avatar-envelopes'
import { AvatarContextChip } from '../../avatar/AvatarContextChip'
import { readNativeChatReply } from '../../../../../shared/native-chat-reply'
import { ChatReplyAction, ChatReplyQuote } from './ChatReply'
import { ChatUnreadDivider } from './ChatUnreadDivider'
import { ChatUserAttachments } from './ChatUserAttachments'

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
        <p className="text-xs text-chat-foreground-faint [overflow-wrap:anywhere]">{attribution}</p>
      ) : null}
      {quote ? <ChatReplyQuote excerpt={quote.excerpt} /> : null}
      <div
        aria-label={attribution ?? translate('components.chat.turn.yourMessage', 'Your message')}
        data-chat-bubble={attribution === null ? 'owner' : 'agent'}
        className={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-sm [overflow-wrap:anywhere] ${attribution === null ? 'bg-chat-user-surface text-chat-foreground-strong' : 'bg-chat-agent-surface text-chat-foreground'}`}
      >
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
  lastPart = true,
  turnId,
  turnKey,
  agent
}: {
  block: ChatBlock
  turnKey: string
  /** The last bubble of its reply item, which carries the item's fork action. */
  lastPart?: boolean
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
        <div
          className="group/reply flex w-full min-w-0 flex-col items-start gap-1"
          data-chat-reply-item={block.itemId}
        >
          <div
            data-chat-bubble="agent"
            className="max-w-full min-w-0 rounded-xl bg-chat-agent-surface px-3.5 py-2.5"
          >
            <Prose text={block.text} streaming={block.streaming} turnId={turnId} />
          </div>
          {lastPart && fork?.responses.has(block.itemId) ? (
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
      // the plan splits every activity into one step per call, so none reaches here
      return null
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
      return (
        <AgentsCard
          turnKey={turnKey}
          agentIds={block.agentIds}
          roster={roster}
          watch={watchAgentsCard}
        />
      )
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
 * One turn: the planned rows in order (a time stamp after a pause, the owner's bubble, the
 * agent's bubbles, work runs, cards and notices), then a footer for how it ended. Nothing in a
 * turn folds away: prose and failures always stay in view.
 */
export function Turn({
  turn,
  index,
  isLatest,
  isWorking,
  rows,
  sources,
  workDetail,
  unreadItemId = null
}: {
  turn: ChatTurn
  index: number
  isLatest: boolean
  isWorking: boolean
  /** The reply the unread line sits above, when it is in this turn. */
  unreadItemId?: string | null
  /** This turn's planned rows, from the whole transcript's plan. */
  rows: readonly NativeChatTranscriptRow[]
  sources: ReadonlyMap<string, ChatTranscriptSource>
  /** How settled runs open by default. */
  workDetail: NativeChatWorkDetail
}): React.JSX.Element {
  const end = turn.end
  const leadCount = turn.blocks.findIndex((block) => block.type !== 'avatar-day')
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

  const answerMarkdown = blocks
    .flatMap((block, blockIndex) =>
      block.type === 'prose' && layout.places[blockIndex] === 'answer' ? [block.text] : []
    )
    .join('\n\n')
  const copyOffered =
    answerMarkdown !== '' &&
    (layout.ending === 'answer' || layout.ending === 'stopped' || layout.ending === 'interrupted')
  const lastPartOf = new Map<string, number>()
  for (const block of turn.blocks) {
    if (block.type === 'prose') {
      lastPartOf.set(block.itemId, block.part)
    }
  }
  const turnEnded = end !== null
  const turnLive = !turnEnded && (turn.recordRunning || (isLatest && isWorking))
  const lastRowKey = rows.findLast((row) => row.kind !== 'stamp')?.key
  const renderStep = (block: ChatBlock): React.ReactNode => (
    <BlockView block={block} turnId={turn.turnId} turnKey={turn.key} agent={turn.agent} />
  )

  const unreadRowKey =
    unreadItemId === null
      ? undefined
      : rows.find((row) => {
          const source =
            row.kind === 'stamp' || row.kind === 'run' ? undefined : sources.get(row.sourceKey)
          return (
            source?.kind === 'block' &&
            source.block.type === 'prose' &&
            source.block.itemId === unreadItemId
          )
        })?.key
  const drawn = rows.map((row) => {
    if (row.kind === 'stamp') {
      return <ChatTimeStamp key={row.key} at={row.at} showDate={row.showDate} />
    }
    if (row.kind === 'run') {
      return (
        <TurnBlockFrame key={row.key} kind="run">
          <WorkRun
            stepKeys={row.stepKeys}
            sources={sources}
            boundaryAt={row.boundaryAt}
            live={turnLive}
            trailing={row.key === lastRowKey}
            turnEnded={turnEnded}
            workDetail={workDetail}
            renderBlock={renderStep}
          />
        </TurnBlockFrame>
      )
    }
    const source = sources.get(row.sourceKey)
    if (source?.kind === 'user') {
      return (
        <Fragment key={row.key}>
          {turn.switched ? <TurnHarness turn={turn} /> : null}
          <UserMessage turn={turn} />
        </Fragment>
      )
    }
    if (source?.kind !== 'block') {
      return null
    }
    const { block } = source
    return (
      <Fragment key={row.key}>
        {row.key === unreadRowKey ? <ChatUnreadDivider /> : null}
        <TurnBlockFrame kind={row.kind}>
          <BlockView
            block={block}
            lastPart={block.type !== 'prose' || lastPartOf.get(block.itemId) === block.part}
            turnId={turn.turnId}
            turnKey={turn.key}
            agent={turn.agent}
          />
        </TurnBlockFrame>
      </Fragment>
    )
  })

  return (
    <section
      className="flex min-w-0 flex-col gap-2"
      aria-label={translate('components.chat.turn.turnAria', 'Turn {{number}}', {
        number: index + 1
      })}
      data-turn-key={turn.key}
    >
      {turn.switched && !turn.user ? <TurnHarness turn={turn} /> : null}
      {drawn}
      <PeersWaitingLine turn={turn} />
      <TurnFooter
        ending={layout.ending}
        startedAt={turn.startedAt}
        durationMs={end?.durationMs}
        copyText={copyOffered ? answerMarkdown : null}
      />
    </section>
  )
}
