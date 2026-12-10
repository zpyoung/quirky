import { useContext } from 'react'
import { Bot, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { useNow } from '@/hooks/use-now'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { nativeChatSubagentPreview } from '../../../../../shared/native-chat-subagent-details'
import { formatSubagentTokens } from '../../../../../shared/native-chat-subagent-group-header'
import { normalizeSubagentState } from '../../../../../shared/native-chat-subagent-summary'
import { formatNativeChatDuration } from '../../../../../shared/native-chat-turn-status'
import type {
  NativeChatSubagentEntry,
  NativeChatSubagentState
} from '../../../../../shared/native-chat-types'
import { ChatSubagentDetailsContext } from '../panels/chat-subagent-details-context'

function stateWord(state: NativeChatSubagentState): string {
  switch (state) {
    case 'working':
      return translate('components.chat.cards.agentStateWorking', 'working')
    case 'idle':
      return translate('components.chat.cards.agentStateIdle', 'idle')
    case 'completed':
      return translate('components.chat.cards.agentStateCompleted', 'completed')
    case 'failed':
      return translate('components.chat.cards.agentStateFailed', 'failed')
    case 'stopped':
      return translate('components.chat.cards.agentStateStopped', 'stopped')
    case 'unverifiable':
      return translate('components.chat.cards.agentStateLostContact', 'lost contact')
  }
}

export function SubagentElapsed({ start, end }: { start: number; end: number | null }) {
  const now = useNow(1_000, end === null)
  return <>{formatNativeChatDuration(((end ?? now) - start) / 1_000)}</>
}

export function SubagentFacts({ entry }: { entry: NativeChatSubagentEntry }) {
  const state = normalizeSubagentState(entry.state)
  const end = state === 'working' ? null : entry.settledAt
  return (
    <>
      {stateWord(state)}
      {entry.startedAt !== undefined && end !== undefined ? (
        <>
          {' '}
          · <SubagentElapsed start={entry.startedAt} end={end} />
        </>
      ) : null}
      {entry.tokens !== undefined
        ? ` · ${translate('components.chat.cards.agentTokens', '{{tokens}} tokens', { tokens: formatSubagentTokens(entry.tokens) })}`
        : null}
    </>
  )
}

const ROW = 'flex min-w-0 w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm'

export function SubagentRow({ entry }: { entry: NativeChatSubagentEntry }) {
  const context = useContext(ChatSubagentDetailsContext)
  const state = normalizeSubagentState(entry.state)
  const { model, role, tool, reply } = nativeChatSubagentPreview(
    entry,
    context?.details.get(entry.id)
  )
  const hint = tool ?? reply
  const contents = (
    <>
      <Bot
        className={cn(
          'mt-0.5 size-3.5 shrink-0 text-muted-foreground',
          state === 'working' && 'text-(--agent-working)',
          state === 'failed' && 'text-destructive',
          state === 'unverifiable' && 'text-chat-warning'
        )}
        aria-hidden
      />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="min-w-0 truncate font-medium">{entry.label}</span>
          {model && <span className="min-w-0 truncate text-xs text-muted-foreground">{model}</span>}
        </span>
        {hint && <span className="block truncate text-xs text-muted-foreground">{hint}</span>}
      </span>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        <SubagentFacts entry={entry} />
      </span>
    </>
  )
  return (
    <li data-agent-state={state}>
      {context ? (
        <HoverCard>
          <HoverCardTrigger asChild>
            <button
              type="button"
              className={cn(
                ROW,
                'hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
              )}
              onClick={(event) => context.open(entry.id, event.currentTarget)}
            >
              {contents}
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </HoverCardTrigger>
          <HoverCardContent side="top" align="start" className="space-y-1.5 text-xs">
            <p className="font-medium [overflow-wrap:anywhere]">{entry.label}</p>
            {role || model ? (
              <p className="text-muted-foreground">{[role, model].filter(Boolean).join(' · ')}</p>
            ) : null}
            {hint ? <p className="line-clamp-6 [overflow-wrap:anywhere]">{hint}</p> : null}
          </HoverCardContent>
        </HoverCard>
      ) : (
        <div className={ROW}>{contents}</div>
      )}
    </li>
  )
}
