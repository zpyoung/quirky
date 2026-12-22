import { GitFork, MoreHorizontal, Undo2, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/confirmation-dialog-context'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { forkStructuredAgentSession } from '@/runtime/structured-agent-session-v1-chat-client'
import { translate } from '@/i18n/i18n'
import type { ChatTurn } from '../chat-turns'
import { forkFailureWords } from '../session/use-chat-fork'
import { useChatTurnEnv } from './chat-turn-env'
import { useChatExecutionHostId } from './use-chat-execution-host-id'

/**
 * What can be done from one turn once the chat has changed harness: rewind to it, fork a new chat
 * from it, or copy it. Each names the harness that made the turn, because that is the one a rewind
 * returns the chat to and a fork starts on. `copyText` is what Copy puts on the clipboard.
 */
export function TurnActionsMenu({
  turn,
  copyText
}: {
  turn: ChatTurn
  copyText: string
}): React.JSX.Element | null {
  const env = useChatTurnEnv()
  const confirm = useConfirmationDialog()
  const executionHostId = useChatExecutionHostId()
  const user = turn.user
  if (!user) {
    return null
  }
  const agentLabel = structuredAgentLabel(turn.agent, executionHostId)
  const crossesSwitch = env.liveAgent !== undefined && turn.agent !== env.liveAgent
  const { rewind } = env
  const rewindSurface =
    rewind && (!rewind.eligibleItemIds || rewind.eligibleItemIds.has(user.itemId)) ? rewind : null
  const completedFork = env.fork
  const response = completedFork?.supported
    ? turn.blocks.findLast(
        (block) => block.type === 'prose' && completedFork.responses.has(block.itemId)
      )
    : undefined
  // Where nothing can open the new chat, as in a plugin's view, forking is left out.
  const forkOffered =
    env.onForked !== undefined &&
    (completedFork?.supported ? response?.type === 'prose' : env.hostServesV1ChatMethods)
  const copy = (): void => {
    void window.api.ui
      .writeClipboardText(copyText)
      .then(() => toast.message(translate('components.chat.markdown.copied', 'Copied')))
      .catch(() => undefined)
  }
  const fork = (): void => {
    if (completedFork?.supported && response?.type === 'prose') {
      void completedFork.run({ throughItemId: response.itemId })
      return
    }
    void forkStructuredAgentSession(env.target, env.sessionId, { fromItemId: user.itemId }).then(
      (result) => {
        if (result.ok) {
          env.onForked?.(result.sessionId, turn.agent)
          return
        }
        toast.error(forkFailureWords(result.reason))
      }
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={translate('components.chat.turn.actions', 'Turn actions')}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MoreHorizontal className="size-3.5" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {rewindSurface ? (
          <DropdownMenuItem
            disabled={rewindSurface.disabledReason !== null}
            title={rewindSurface.disabledReason ?? undefined}
            onSelect={() => {
              void rewindSurface.request(user.itemId, confirm, {
                agentLabel,
                laterTurns: turn.laterTurns,
                returnsToAgent: crossesSwitch,
                startsFresh: env.harnessCapabilities?.(turn.agent)?.rewind === false
              })
            }}
          >
            <Undo2 aria-hidden="true" />
            {translate('components.chat.turn.rewindHere', 'Rewind here')}
            {crossesSwitch ? (
              <span className="text-muted-foreground">
                {translate('components.chat.turn.rewindBackTo', 'back to {{agent}}', {
                  agent: agentLabel
                })}
              </span>
            ) : null}
          </DropdownMenuItem>
        ) : null}
        {forkOffered ? (
          <DropdownMenuItem disabled={completedFork?.pending} onSelect={fork}>
            <GitFork aria-hidden="true" />
            {translate('components.chat.turn.forkHere', 'Fork from here')}
            <span className="text-muted-foreground">
              {translate('components.chat.turn.forkNewChat', 'new {{agent}} chat', {
                agent: agentLabel
              })}
            </span>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={copy}>
          <Copy aria-hidden="true" />
          {translate('components.chat.turn.copyTurn', 'Copy')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
