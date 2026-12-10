import { MessagesSquare, SquareTerminal } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { formatAgentTypeLabel } from '../../../../shared/agent-type-label'
import type { AgentType } from '../../../../shared/agent-status-types'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { ResumeInNewCliTooltipText } from './ai-vault-session-cli-fork-copy'

/** History opens a new tab; active-tab controls switch surfaces. */
export function AiVaultSessionSurfaceSwitchMenuItems({
  action,
  menuKind,
  tooltipSide,
  chatPending,
  chatUnavailableLabel,
  onResumeInNewChat,
  onResumeInNewCli,
  engine,
  cliPending = false
}: {
  action: 'resume' | 'switch'
  menuKind: 'dropdown' | 'context'
  tooltipSide: 'left' | 'right'
  chatPending?: boolean
  chatUnavailableLabel?: string
  onResumeInNewChat?: (event: Event) => void
  onResumeInNewCli?: (event: Event) => void
  /** The agent a switch to the terminal continues in. */
  engine?: AgentType
  cliPending?: boolean
}): React.JSX.Element {
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  return (
    <>
      {onResumeInNewChat ? (
        <Item
          onSelect={onResumeInNewChat}
          disabled={chatPending || !!chatUnavailableLabel}
          aria-busy={chatPending || undefined}
        >
          <MessagesSquare className="size-3.5" />
          {chatUnavailableLabel ??
            (action === 'resume'
              ? translate(
                  'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewNativeChat',
                  'Resume in New Chat'
                )
              : translate(
                  'components.tab.bar.SortableTabContextMenu.switchToChatView',
                  'Continue in Chat'
                ))}
        </Item>
      ) : null}
      {onResumeInNewCli ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Item onSelect={onResumeInNewCli} disabled={cliPending} aria-busy={cliPending}>
              {cliPending ? (
                <LoadingSpinner className="size-3.5" />
              ) : (
                <SquareTerminal className="size-3.5" />
              )}
              {action === 'resume'
                ? translate(
                    'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewCli',
                    'Resume in New Terminal'
                  )
                : translate(
                    'components.tab.bar.SortableTabContextMenu.switchToTerminalView',
                    'Continue in {{engine}} terminal',
                    { engine: formatAgentTypeLabel(engine) }
                  )}
            </Item>
          </TooltipTrigger>
          <TooltipContent side={tooltipSide} sideOffset={8}>
            <ResumeInNewCliTooltipText />
          </TooltipContent>
        </Tooltip>
      ) : null}
    </>
  )
}
