import { useEffect, useRef, useState, type ReactNode } from 'react'
import { GitFork } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { StructuredAgentContextUsage } from '../../../../../shared/structured-agent-session-context-usage'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { forkStructuredAgentSession } from '@/runtime/structured-agent-session-v1-chat-client'
import { formatElapsed } from '../turn/elapsed'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import { cacheExpiresSoon, cacheMsRemaining, formatCacheClock } from './cache-timer'
import { useClock } from './use-clock'
import { ChatHandleField } from './ChatHandleField'
import { ChatUndoRewindAction } from './ChatUndoRewindAction'

export type ChatHeaderStatus =
  | { kind: 'working'; startedAt: number | null }
  | { kind: 'waiting' }
  | { kind: 'ready'; agentsRunning: number }
  | { kind: 'done'; agentsRunning: number }

/** What a refused or failed fork tells the person. */
export function forkFailureWords(reason: 'unsupported' | 'busy' | 'failed'): string {
  switch (reason) {
    case 'unsupported':
      return translate('components.chat.header.forkUnsupported', "This agent can't fork a chat.")
    case 'busy':
      return translate('components.chat.header.forkBusy', 'Wait for the turn to finish, then fork.')
    case 'failed':
      return translate('components.chat.header.forkFailed', 'Could not fork this chat.')
  }
}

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
 * ping handle, the harness and model it runs, its status, the context window in use, Claude's cache timer, and Fork where the host supports it.
 */
export function ChatHeader({
  title,
  agentLabel,
  modelLabel,
  status,
  contextUsage,
  journalItems,
  journalEpoch,
  sessionAgent,
  target,
  sessionId,
  forkAvailable,
  onRename,
  onForked,
  brainstormChip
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
  journalEpoch?: string | null
  sessionAgent: string
  target: RuntimeClientTarget
  sessionId: string
  /** The host advertises `agentSession.fork`. */
  forkAvailable: boolean
  onRename: ((title: string) => void) | undefined
  onForked: ((sessionId: string, agent?: string) => void) | undefined
  /** The mark a brainstorm chat carries, drawn after the status. */
  brainstormChip?: ReactNode
}): React.JSX.Element {
  const [cacheWarm, setCacheWarm] = useState(false)
  const now = useClock(status.kind === 'working' || cacheWarm, journalItems)
  const cacheTtlMs = useAppStore((state) =>
    state.settings?.promptCacheTimerEnabled ? state.settings.promptCacheTtlMs : 0
  )
  const cacheMsLeft = cacheMsRemaining(journalItems, sessionAgent, now, cacheTtlMs)
  const cacheTicking = cacheMsLeft !== null
  useEffect(() => {
    setCacheWarm(cacheTicking)
  }, [cacheTicking])
  const [forking, setForking] = useState(false)
  const [forkUnsupported, setForkUnsupported] = useState(false)
  const turnBusy = status.kind === 'working' || status.kind === 'waiting'
  const fork = (): void => {
    setForking(true)
    void forkStructuredAgentSession(target, sessionId)
      .then((result) => {
        if (result.ok) {
          onForked?.(result.sessionId)
          return
        }
        setForkUnsupported(result.reason === 'unsupported')
        toast.error(forkFailureWords(result.reason))
      })
      .finally(() => setForking(false))
  }
  return (
    <header className="flex min-h-10 min-w-0 items-center gap-3 border-b border-border px-3 text-xs text-muted-foreground">
      <h2 className="min-w-0 flex-1 text-sm font-semibold text-foreground">
        <TitleField title={title || agentLabel} onRename={onRename} />
      </h2>
      <ChatHandleField target={target} sessionId={sessionId} />
      <span className="shrink-0" data-chat-header-agent="" title={agentLabel}>
        {modelLabel ? `${agentLabel} · ${modelLabel}` : agentLabel}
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
      {brainstormChip}
      {contextUsage && (
        <span
          className="shrink-0"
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
      {journalEpoch ? (
        <ChatUndoRewindAction
          target={target}
          sessionId={sessionId}
          epoch={journalEpoch}
          busy={turnBusy}
        />
      ) : null}
      {forkAvailable && !forkUnsupported && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={turnBusy || forking}
          title={
            turnBusy
              ? translate('components.chat.header.forkWhenTurnEnds', 'Available when the turn ends')
              : translate('components.chat.header.forkThisChat', 'Fork this chat')
          }
          onClick={fork}
        >
          <GitFork aria-hidden="true" />
          {translate('components.chat.header.fork', 'Fork')}
        </Button>
      )}
    </header>
  )
}
