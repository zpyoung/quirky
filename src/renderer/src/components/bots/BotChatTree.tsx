import { BOT_TRIGGER_CHAT_PAGE_SIZE } from '../../../../shared/bots/bot-limits'
import { useEffect, useRef, useState } from 'react'
import { GitBranch, MessageSquare } from 'lucide-react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { activateAiVaultStructuredSession } from '@/lib/activate-ai-vault-structured-session'
import { revealTerminalPane } from '@/lib/reveal-terminal-pane'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { BotChat } from '../../../../shared/bots/bot-types'
import type { BotWorker } from '../../../../shared/bots/bot-worker'
import { parseExecutionHostId } from '../../../../shared/execution-host'
import { parsePaneKey } from '../../../../shared/stable-pane-id'
import type { BotsChatsResult } from '../../../../shared/rpc-contract/bots-params'
import { openBot } from './open-bot'

const LOCAL = { kind: 'local' } as const
const ROW =
  'flex w-full min-w-0 items-center gap-1.5 rounded-sm py-1 pr-2 text-left text-xs hover:bg-worktree-sidebar-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50'

function openWorker(worker: BotWorker): void {
  const host = parseExecutionHostId(worker.hostId)
  if (worker.sessionId !== null) {
    void activateAiVaultStructuredSession(
      { structuredSession: { sessionId: worker.sessionId, workspaceId: worker.worktreeId } },
      undefined,
      host?.kind === 'runtime' ? { kind: 'environment', environmentId: host.environmentId } : LOCAL
    )
    return
  }
  const parts = parsePaneKey(worker.paneKey)
  if (
    parts === null ||
    !revealTerminalPane({
      worktreeId: worker.worktreeId,
      tabId: parts.tabId,
      leafId: parts.leafId,
      executionHostId: host?.id ?? null
    })
  ) {
    toast.error(
      translate(
        'components.avatar.bots.workerUnavailable',
        'This worker’s pane is no longer available.'
      )
    )
  }
}

function ChatBranch({
  botId,
  chat,
  workers
}: {
  botId: string
  chat: BotChat
  workers: readonly BotWorker[]
}) {
  const sessionId = chat.sessionId ?? chat.lastSessionId
  return (
    <li>
      <button
        type="button"
        className={`${ROW} pl-2`}
        disabled={sessionId === undefined}
        onClick={() => openBot(botId, { kind: 'home' }, sessionId)}
      >
        <MessageSquare aria-hidden="true" className="size-3 shrink-0" />
        <span className="flex-1 truncate">
          {chat.kind === 'home' ? translate('components.avatar.bots.homeChat', 'Home') : chat.title}
        </span>
        {chat.sessionId === null ? (
          <span className="text-muted-foreground">
            {translate('components.avatar.bots.endedChat', 'Ended')}
          </span>
        ) : null}
      </button>
      {workers.length === 0 ? null : (
        <ul className="ml-4 border-l border-worktree-sidebar-border">
          {workers.map((worker) => (
            <li key={`${worker.hostId}:${worker.paneKey}`}>
              <button type="button" className={`${ROW} pl-2`} onClick={() => openWorker(worker)}>
                <GitBranch aria-hidden="true" className="size-3 shrink-0" />
                <span className="truncate">
                  {translate('components.avatar.bots.workerName', '{{agent}} worker', {
                    agent: structuredAgentLabel(worker.agent)
                  })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

export function BotChatTree({ botId, id }: { botId: string; id: string }): React.JSX.Element {
  const [page, setPage] = useState<BotsChatsResult | null>(null)
  const [error, setError] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const pending = useRef(false)
  useEffect(() => {
    let current = true
    void callRuntimeRpc<BotsChatsResult>(LOCAL, 'bots.chats', { botId })
      .then((result) => {
        if (current) {
          setPage(result)
        }
      })
      .catch(() => {
        if (current) {
          setError(true)
        }
      })
    return () => {
      current = false
    }
  }, [botId])
  const append = async () => {
    const last = page?.chats.at(-1)
    if (last === undefined || pending.current) {
      return
    }
    pending.current = true
    setLoadingOlder(true)
    setError(false)
    try {
      const next = await callRuntimeRpc<BotsChatsResult>(LOCAL, 'bots.chats', {
        botId,
        before: { id: last.id, lastActiveAt: last.lastActiveAt }
      })
      setPage((page) =>
        page === null
          ? next
          : {
              ...page,
              chats: page.chats.concat(next.chats),
              workers: page.workers.concat(next.workers),
              older: next.older
            }
      )
    } catch {
      setError(true)
    } finally {
      pending.current = false
      setLoadingOlder(false)
    }
  }
  const workersByChat = new Map<string, BotWorker[]>()
  for (const worker of page?.workers ?? []) {
    const group = workersByChat.get(worker.chatId)
    if (group === undefined) {
      workersByChat.set(worker.chatId, [worker])
    } else {
      group.push(worker)
    }
  }
  return (
    <div
      id={id}
      className="ml-6 border-l border-worktree-sidebar-border pl-1"
      data-testid="bot-chat-tree"
    >
      {error ? (
        <p role="alert" className="px-2 py-1 text-xs text-muted-foreground">
          {translate('components.avatar.bots.chatLoadFailed', 'Could not load chats.')}
        </p>
      ) : null}
      {page === null && !error ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {translate('components.avatar.bots.loading', 'Loading…')}
        </p>
      ) : null}
      {page ? (
        <ul>
          {page.home ? (
            <ChatBranch
              botId={botId}
              chat={page.home}
              workers={workersByChat.get(page.home.id) ?? []}
            />
          ) : null}
          {page.chats.map((chat) => (
            <ChatBranch
              key={chat.id}
              botId={botId}
              chat={chat}
              workers={workersByChat.get(chat.id) ?? []}
            />
          ))}
        </ul>
      ) : null}
      {page && page.older > 0 ? (
        <button
          type="button"
          className={`${ROW} pl-2 text-muted-foreground`}
          disabled={loadingOlder}
          onClick={() => void append()}
        >
          {translate('components.avatar.bots.showOlder', 'Show {{count}} older', {
            count: Math.min(page.older, BOT_TRIGGER_CHAT_PAGE_SIZE)
          })}
        </button>
      ) : null}
    </div>
  )
}
