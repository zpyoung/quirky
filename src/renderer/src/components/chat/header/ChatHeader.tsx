import { useEffect, useRef, useState, type ReactNode } from 'react'
import { GitFork } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type { StructuredAgentContextUsage } from '../../../../../shared/structured-agent-session-context-usage'
import { formatElapsed } from '../turn/elapsed'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import { cacheExpiresSoon, cacheMsRemaining, formatCacheClock } from './cache-timer'
import { useClock } from './use-clock'
import type { ChatHeaderFork } from './use-chat-header-fork'

export type ChatHeaderStatus =
  | { kind: 'working'; startedAt: number | null }
  | { kind: 'waiting' }
  | { kind: 'ready'; agentsRunning: number }
  | { kind: 'done'; agentsRunning: number }

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

function agentsRunningWords(count: number): string {
  if (count <= 0) {
    return ''
  }
  return count === 1
    ? translate('components.chat.header.agentRunningOne', ' · {{count}} agent running', { count })
    : translate('components.chat.header.agentsRunningMany', ' · {{count}} agents running', {
        count
      })
}

function statusWords(status: ChatHeaderStatus, now: number): string {
  switch (status.kind) {
    case 'working':
      return translate('components.chat.header.working', 'Working · {{elapsed}}', {
        elapsed: formatElapsed(now - (status.startedAt ?? now))
      })
    case 'waiting':
      return translate('components.chat.header.waitingOnYou', 'Waiting on you')
    case 'ready':
      return translate('components.chat.header.ready', 'Ready{{agents}}', {
        agents: agentsRunningWords(status.agentsRunning)
      })
    case 'done':
      return translate('components.chat.header.done', 'Done{{agents}}', {
        agents: agentsRunningWords(status.agentsRunning)
      })
  }
}

function TitleField({
  title,
  onRename
}: {
  title: string
  onRename: ((title: string) => void) | undefined
}): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const input = useRef<HTMLInputElement | null>(null)
  const cancelled = useRef(false)
  useEffect(() => {
    if (editing) {
      cancelled.current = false
      input.current?.focus()
      input.current?.select()
    }
  }, [editing])
  const save = (): void => {
    if (cancelled.current) {
      return
    }
    const next = (input.current?.value ?? '').trim()
    setEditing(false)
    if (next !== '' && next !== title) {
      onRename?.(next)
    }
  }
  if (editing && onRename) {
    return (
      <Input
        ref={input}
        aria-label={translate('components.chat.header.chatTitle', 'Chat title')}
        defaultValue={title}
        maxLength={200}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            save()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            cancelled.current = true
            setEditing(false)
          }
        }}
      />
    )
  }
  return onRename ? (
    <button
      type="button"
      aria-label={translate('components.chat.header.renameChat', 'Rename chat: {{title}}', {
        title
      })}
      onClick={() => setEditing(true)}
      className="block max-w-full cursor-text truncate rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {title}
    </button>
  ) : (
    <span className="block max-w-full truncate">{title}</span>
  )
}

/**
 * The row above the transcript: the chat's title (click to rename when a setter is wired), its
 * ping handle, the harness and model it runs, its status, the context window in use, Claude's cache
 * timer, its pinned context, Start fresh, and Fork. In a narrow pane its actions are icons, and the
 * narrowest leaves out the context window. It draws what it is given; `handle`, `context`,
 * `undoRewind`, `freshStart` and `fork` are absent where a chat offers none.
 */
export function ChatHeader({
  title,
  agentLabel,
  modelLabel,
  status,
  contextUsage,
  journalItems,
  sessionAgent,
  onRename,
  workflowChip,
  handle,
  cacheTtlMs,
  context,
  undoRewind,
  freshStart,
  candidates,
  fork,
  trailing
}: {
  title: string
  /** The harness the chat is on now. */
  agentLabel: string
  /** The model and effort it runs, when the session has reported them. */
  modelLabel: string | null
  status: ChatHeaderStatus
  contextUsage: StructuredAgentContextUsage | null
  /** The loaded journal, which carries the newest turn's cache facts. */
  journalItems: readonly AgentJournalRenderItem[]
  sessionAgent: string
  onRename: ((title: string) => void) | undefined
  /** The mark a workflow chat carries, drawn after the status. */
  workflowChip?: ReactNode
  /** The chat's ping handle, drawn after the title. */
  handle?: ReactNode
  /** How long the agent's prompt cache lasts; 0 draws no timer. */
  cacheTtlMs: number
  /** Opens the chat's pinned context. */
  context?: ReactNode
  /** Undo of the last rewind, drawn before Fork. */
  undoRewind?: ReactNode
  /** Goes on with the request in a new chat, drawn before Fork. */
  freshStart?: ReactNode
  /** Opens the chat's candidate checkpoints, drawn before Fork. */
  candidates?: ReactNode
  fork?: ChatHeaderFork
  /** Drawn at the end of the row. */
  trailing?: ReactNode
}): React.JSX.Element {
  const [cacheWarm, setCacheWarm] = useState(false)
  const now = useClock(status.kind === 'working' || cacheWarm, journalItems)
  const cacheMsLeft = cacheMsRemaining(journalItems, sessionAgent, now, cacheTtlMs)
  const cacheTicking = cacheMsLeft !== null
  useEffect(() => {
    setCacheWarm(cacheTicking)
  }, [cacheTicking])
  const running = modelLabel ? `${agentLabel} · ${modelLabel}` : agentLabel
  const turnBusy = status.kind === 'working' || status.kind === 'waiting'
  return (
    <header className="@container/header flex min-h-10 min-w-0 items-center gap-3 border-b border-border px-3 text-xs text-muted-foreground">
      <h2 className="min-w-24 flex-1 text-sm font-semibold text-foreground">
        <TitleField title={title || agentLabel} onRename={onRename} />
      </h2>
      {handle}
      <span className="min-w-0 truncate" data-chat-header-agent="" title={running}>
        {running}
      </span>
      <span className="flex shrink-0 items-center gap-1.5" role="status">
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 rounded-full',
            status.kind === 'working' && 'animate-pulse bg-chat-warning motion-reduce:animate-none',
            status.kind === 'waiting' && 'bg-chat-warning',
            (status.kind === 'ready' || status.kind === 'done') && 'bg-chat-foreground-faint'
          )}
        />
        {statusWords(status, now)}
      </span>
      {workflowChip}
      {contextUsage && (
        <span
          className="hidden shrink-0 @xl/header:inline"
          title={
            contextUsage.estimated
              ? translate(
                  'components.chat.header.contextTokensEstimated',
                  '{{used}} of {{window}} tokens (estimated)',
                  {
                    used: contextUsage.usedTokens.toLocaleString(),
                    window: contextUsage.windowTokens.toLocaleString()
                  }
                )
              : translate('components.chat.header.contextTokens', '{{used}} of {{window}} tokens', {
                  used: contextUsage.usedTokens.toLocaleString(),
                  window: contextUsage.windowTokens.toLocaleString()
                })
          }
        >
          {translate(
            'components.chat.header.contextTokensCompact',
            '{{used}} / {{window}} tokens',
            {
              used: compact.format(contextUsage.usedTokens),
              window: compact.format(contextUsage.windowTokens)
            }
          )}
        </span>
      )}
      {cacheMsLeft !== null && (
        <span
          className={cn('shrink-0', cacheExpiresSoon(cacheMsLeft) && 'text-chat-warning')}
          title={translate(
            'components.chat.header.cacheTimeLeft',
            "Time left before the agent's prompt cache expires"
          )}
        >
          {translate('components.chat.header.cacheClock', 'Cache {{clock}}', {
            clock: formatCacheClock(cacheMsLeft)
          })}
        </span>
      )}
      {context}
      {undoRewind}
      {freshStart}
      {candidates}
      {fork && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={turnBusy || fork.forking}
          title={
            turnBusy
              ? translate('components.chat.header.forkWhenTurnEnds', 'Available when the turn ends')
              : translate('components.chat.header.forkThisChat', 'Fork this chat')
          }
          onClick={fork.run}
        >
          <GitFork aria-hidden="true" />
          <span className="sr-only @4xl/header:not-sr-only">
            {translate('components.chat.header.fork', 'Fork')}
          </span>
        </Button>
      )}
      {trailing}
    </header>
  )
}
