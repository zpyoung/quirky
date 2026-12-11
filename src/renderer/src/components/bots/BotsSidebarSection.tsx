import React from 'react'
import { Bot, ChevronDown, ChevronRight, MoreHorizontal, Pause, Play, Plus } from 'lucide-react'
import { AgentStateDot } from '@/components/AgentStateDot'
import { AgentWorkingSpinner } from '@/components/AgentWorkingSpinner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { BOT_TEMPLATES } from '../../../../shared/bots/bot-templates'
import type { BotSummary } from '../../../../shared/rpc-contract/bots-params'
import { botInitials, openBot, openBotsPanel } from './open-bot'
import { setAllBotsPaused, useBots } from './use-bots-state'
import { BotChatTree } from './BotChatTree'
import { BotLegacyRecordsDialog } from './BotLegacyRecordsDialog'

const ROW_CLASS =
  'flex h-7 w-full min-w-0 items-center gap-2 rounded-md pr-2 text-left text-xs outline-none hover:bg-worktree-sidebar-accent focus-visible:ring-1 focus-visible:ring-ring'

const ICON_BUTTON_CLASS =
  'inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-worktree-sidebar-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring [&_svg]:size-3.5'

function statusLine(summary: BotSummary, allPaused: boolean): string {
  if (summary.bot.paused || allPaused) {
    return translate('components.avatar.bots.status.paused', 'Paused')
  }
  if (summary.needsYou > 0) {
    return translate('components.avatar.bots.status.needsYou', '{{count}} need you', {
      count: summary.needsYou
    })
  }
  return summary.newestLine ?? translate('components.avatar.bots.status.idle', 'Nothing open')
}

function BotRow(props: {
  summary: BotSummary
  allPaused: boolean
  selected: boolean
}): React.JSX.Element {
  const { summary, allPaused } = props
  const paused = summary.bot.paused || allPaused
  const [expanded, setExpanded] = React.useState(false)
  const treeId = React.useId()
  return (
    <div>
      <div className="flex items-center gap-0.5 pr-2">
        <HoverCard>
          <HoverCardTrigger asChild>
            <button
              type="button"
              data-testid="bot-row"
              data-bot-id={summary.bot.id}
              aria-current={props.selected ? 'true' : undefined}
              className={cn(
                ROW_CLASS,
                'cursor-pointer pl-3',
                props.selected && 'bg-worktree-sidebar-accent'
              )}
              onClick={() => openBot(summary.bot.id)}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'inline-flex size-4 shrink-0 items-center justify-center rounded-sm bg-muted text-3xs font-semibold text-muted-foreground',
                  paused && 'opacity-60'
                )}
              >
                {botInitials(summary.bot.name)}
              </span>
              <span className="min-w-0 flex-1 truncate">
                <span className={cn('font-medium', paused && 'text-muted-foreground')}>
                  {summary.bot.name}
                </span>
                <span className="ml-1.5 text-muted-foreground">
                  {statusLine(summary, allPaused)}
                </span>
              </span>
              {paused ? (
                <Pause aria-hidden="true" className="size-3 text-muted-foreground" />
              ) : summary.needsYou > 0 ? (
                <AgentStateDot state="waiting" />
              ) : summary.working ? (
                <AgentWorkingSpinner />
              ) : null}
            </button>
          </HoverCardTrigger>
          <HoverCardContent side="right" className="flex flex-col items-start gap-2 text-xs">
            <span className="font-semibold">{summary.bot.name}</span>
            <p className="line-clamp-3 text-muted-foreground">{summary.bot.instructions}</p>
            <span className="text-muted-foreground">{statusLine(summary, allPaused)}</span>
            <Button variant="outline" size="xs" onClick={() => openBot(summary.bot.id)}>
              {translate('components.avatar.bots.openHome', 'Open Home')}
            </Button>
          </HoverCardContent>
        </HoverCard>
        <button
          type="button"
          className={ICON_BUTTON_CLASS}
          aria-expanded={expanded}
          {...(expanded ? { 'aria-controls': treeId } : {})}
          aria-label={
            expanded
              ? translate('components.avatar.bots.collapseChats', 'Hide {{name}} chats', {
                  name: summary.bot.name
                })
              : translate('components.avatar.bots.expandChats', 'Show {{name}} chats', {
                  name: summary.bot.name
                })
          }
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        </button>
      </div>
      {expanded ? <BotChatTree botId={summary.bot.id} id={treeId} /> : null}
    </div>
  )
}

/** The Bots section in the left sidebar: bots with their status, a + menu and Pause all bots. */
export default function BotsSidebarSection(): React.JSX.Element | null {
  const [legacyOpen, setLegacyOpen] = React.useState(false)
  const { available, list, selectedBotId } = useBots()
  if (!available || list === null) {
    return null
  }
  const drafts = list.drafts.length
  return (
    <section
      aria-label={translate('components.avatar.bots.title', 'Bots')}
      data-testid="bots-section"
      className="max-h-[30%] shrink-0 overflow-y-auto worktree-sidebar-scrollbar pb-1"
    >
      <div className="flex h-6 items-center gap-1.5 pl-3 pr-2">
        <span className="flex-1 truncate text-xs font-medium text-muted-foreground">
          {translate('components.avatar.bots.title', 'Bots')}
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger
            className={ICON_BUTTON_CLASS}
            aria-label={translate('components.avatar.bots.options', 'Bot options')}
          >
            <MoreHorizontal aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setLegacyOpen(true)}>
              {translate('components.avatar.bots.legacy.title', 'Review legacy channel data')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void setAllBotsPaused(!list.allPaused)}>
              {list.allPaused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
              {list.allPaused
                ? translate('components.avatar.bots.resumeAll', 'Resume all bots')
                : translate('components.avatar.bots.pauseAll', 'Pause all bots')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger
            className={ICON_BUTTON_CLASS}
            aria-label={translate('components.avatar.bots.new', 'New bot')}
            data-testid="new-bot-btn"
          >
            <Plus aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {BOT_TEMPLATES.map((template) => (
              <DropdownMenuItem
                key={template.key}
                onSelect={() => openBotsPanel({ kind: 'new', template: template.key })}
              >
                <Bot aria-hidden="true" />
                {template.name}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => openBotsPanel({ kind: 'new', template: null })}>
              <Plus aria-hidden="true" />
              {translate('components.avatar.bots.newBlank', 'New bot from scratch')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {drafts > 0 ? (
        <button
          type="button"
          data-testid="bot-drafts-row"
          className={cn(ROW_CLASS, 'cursor-pointer pl-3 text-muted-foreground')}
          onClick={() => openBotsPanel({ kind: 'home' })}
        >
          <AgentStateDot state="waiting" />
          {translate('components.avatar.bots.drafts', '{{count}} bot drafts to review', {
            count: drafts
          })}
        </button>
      ) : null}
      {list.bots.length === 0 && drafts === 0 ? (
        <button
          type="button"
          data-testid="bots-empty-row"
          className={cn(ROW_CLASS, 'cursor-pointer pl-3 text-muted-foreground')}
          onClick={() => openBotsPanel({ kind: 'new', template: null })}
        >
          <Plus aria-hidden="true" className="size-3.5" />
          {translate(
            'components.avatar.bots.empty',
            'No bots yet. Ask the avatar for one, or start one here.'
          )}
        </button>
      ) : (
        list.bots.map((summary) => (
          <BotRow
            key={summary.bot.id}
            summary={summary}
            allPaused={list.allPaused}
            selected={summary.bot.id === selectedBotId}
          />
        ))
      )}
      {legacyOpen ? <BotLegacyRecordsDialog close={() => setLegacyOpen(false)} /> : null}
    </section>
  )
}
