import React, { useState } from 'react'
import { ArrowLeft, Pause, Play, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { BotItem, BotItemStatus, BotWait } from '../../../../shared/bots/bot-types'
import type { BotsGetResult } from '../../../../shared/rpc-contract/bots-params'
import { BotDraftsList, NewBotForm } from './BotCreateViews'
import { BotItemView } from './BotItemView'
import { BotSettingsView } from './BotSettingsView'
import { botInitials } from './open-bot'
import { setBotPaused, showBotsView, useBots } from './use-bots-state'

function statusLabel(status: BotItemStatus): string {
  switch (status) {
    case 'planned':
      return translate('components.avatar.bots.item.planned', 'Planned')
    case 'working':
      return translate('components.avatar.bots.item.working', 'In progress')
    case 'waiting':
      return translate('components.avatar.bots.item.waiting', 'Waiting')
    case 'watching':
      return translate('components.avatar.bots.item.watching', 'Watching')
    case 'needs-you':
      return translate('components.avatar.bots.item.needsYou', 'Needs you')
    case 'snoozed':
      return translate('components.avatar.bots.item.snoozed', 'Snoozed')
    case 'done':
      return translate('components.avatar.bots.item.done', 'Done')
    case 'canceled':
      return translate('components.avatar.bots.item.canceled', 'Canceled')
  }
}

function age(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

function ItemRow({ item }: { item: BotItem }): React.JSX.Element {
  return (
    <button
      type="button"
      data-testid="bot-item-row"
      className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      onClick={() => showBotsView({ kind: 'item', itemId: item.id })}
    >
      <span className="shrink-0 tabular-nums text-muted-foreground">#{item.number}</span>
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
      {item.waitingOn !== null && item.status === 'waiting' ? (
        <span className="max-w-[40%] truncate text-muted-foreground">{item.waitingOn}</span>
      ) : null}
      <span className="shrink-0 text-muted-foreground">{age(item.updatedAt)}</span>
    </button>
  )
}

function ItemGroup(props: {
  status: BotItemStatus
  items: BotItem[]
  folded?: boolean
}): React.JSX.Element | null {
  const [open, setOpen] = useState(props.folded !== true)
  if (props.items.length === 0) {
    return null
  }
  return (
    <section className="flex flex-col gap-0.5" data-testid={`bot-items-${props.status}`}>
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
        onClick={() => setOpen(!open)}
      >
        {statusLabel(props.status)}
        <span className="tabular-nums">{props.items.length}</span>
      </button>
      {open ? props.items.map((item) => <ItemRow key={item.id} item={item} />) : null}
    </section>
  )
}

function waitLabel(wait: BotWait): string {
  return wait.kind === 'reminder'
    ? translate('components.avatar.bots.upcoming.reminder', 'Reminder: {{note}}', {
        note: wait.note
      })
    : translate('components.avatar.bots.upcoming.wait', 'Wait: {{note}}', { note: wait.note })
}

function Upcoming({ detail }: { detail: BotsGetResult }): React.JSX.Element {
  const { schedule } = detail.bot
  return (
    <section className="flex flex-col gap-1 px-2 text-xs" data-testid="bot-upcoming">
      <h3 className="font-medium text-muted-foreground">
        {translate('components.avatar.bots.upcoming.title', 'Upcoming')}
      </h3>
      {detail.waits.map((wait) => (
        <div key={wait.id} className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{waitLabel(wait)}</span>
          <span className="shrink-0 text-muted-foreground">{age(wait.dueAt)}</span>
        </div>
      ))}
      {schedule !== null ? (
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{schedule.summary}</span>
          <span className="shrink-0 text-muted-foreground">
            {schedule.confirmedAt === null
              ? translate('components.avatar.bots.upcoming.proposed', 'needs your confirmation')
              : schedule.nextRunAt === null
                ? '—'
                : age(schedule.nextRunAt)}
          </span>
        </div>
      ) : null}
      <div className="text-muted-foreground">
        {translate('components.avatar.bots.upcoming.tidy', 'Memory tidy-up nightly after 03:00')}
      </div>
    </section>
  )
}

function HomeView({ detail }: { detail: BotsGetResult }): React.JSX.Element {
  const paused = detail.bot.paused || detail.allPaused
  const byStatus = (status: BotItemStatus): BotItem[] =>
    detail.items.filter((item) => item.status === status)
  const hasItems = detail.items.length > 0
  return (
    <div className="flex flex-col gap-3">
      {paused ? (
        <div
          role="status"
          data-testid="bot-paused-banner"
          className="mx-2 flex items-center gap-2 rounded-md border border-border bg-muted/40 px-2 py-1.5 text-xs"
        >
          <span className="min-w-0 flex-1">
            {translate(
              'components.avatar.bots.paused',
              'Paused. Nothing runs for you until you turn it back on.'
            )}
          </span>
          {detail.bot.paused ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => void setBotPaused(detail.bot.id, false)}
            >
              <Play aria-hidden="true" />
              {translate('components.avatar.bots.resume', 'Resume')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {!hasItems ? (
        <div
          className="mx-2 flex flex-col gap-1 text-xs text-muted-foreground"
          data-testid="bot-first-screen"
        >
          <p>
            {translate(
              'components.avatar.bots.firstScreen',
              '{{name}} is getting to know your setup. Tell it what you need in its Home chat; its work shows here as items.',
              { name: detail.bot.name }
            )}
          </p>
          {detail.bot.schedule !== null && detail.bot.schedule.confirmedAt === null ? (
            <p>
              {translate(
                'components.avatar.bots.firstScreenSchedule',
                'Confirm its schedule in settings to let it run on its own.'
              )}
            </p>
          ) : null}
        </div>
      ) : null}
      <ItemGroup status="needs-you" items={byStatus('needs-you')} />
      <ItemGroup status="working" items={byStatus('working')} />
      <ItemGroup status="waiting" items={byStatus('waiting')} />
      <ItemGroup status="watching" items={byStatus('watching')} folded />
      <ItemGroup status="snoozed" items={byStatus('snoozed')} folded />
      <ItemGroup status="planned" items={byStatus('planned')} folded />
      <ItemGroup status="done" items={[...byStatus('done'), ...byStatus('canceled')]} folded />
      <Upcoming detail={detail} />
    </div>
  )
}

function PanelHeader({ detail }: { detail: BotsGetResult }): React.JSX.Element {
  const { view } = useBots()
  const paused = detail.bot.paused || detail.allPaused
  return (
    <div className="flex items-center gap-2 border-b border-border px-2 py-1.5">
      {view.kind !== 'home' ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={translate('components.avatar.bots.back', 'Back to Home')}
          onClick={() => showBotsView({ kind: 'home' })}
        >
          <ArrowLeft aria-hidden="true" />
        </Button>
      ) : null}
      <span
        aria-hidden="true"
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-3xs font-semibold text-muted-foreground"
      >
        {botInitials(detail.bot.name)}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{detail.bot.name}</div>
        <div className="truncate text-xs text-muted-foreground">
          {paused
            ? translate('components.avatar.bots.status.paused', 'Paused')
            : translate('components.avatar.bots.usage', '{{turns}} turns · {{wakes}} wakes', {
                turns: detail.usage.turns,
                wakes: detail.usage.wakes
              })}
        </div>
      </div>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={
          paused
            ? translate('components.avatar.bots.resume', 'Resume')
            : translate('components.avatar.bots.pause', 'Pause')
        }
        disabled={detail.allPaused && !detail.bot.paused}
        onClick={() => void setBotPaused(detail.bot.id, !detail.bot.paused)}
      >
        {detail.bot.paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={translate('components.avatar.bots.settings', 'Bot settings')}
        className={cn(view.kind === 'settings' && 'bg-accent')}
        onClick={() => showBotsView({ kind: 'settings' })}
      >
        <Settings aria-hidden="true" />
      </Button>
    </div>
  )
}

/** The right-sidebar Bots panel: a bot's Home (items and upcoming), one item, its settings, or a new bot. */
export default function BotHomePanel(): React.JSX.Element {
  const { list, detail, view, item, selectedBotId } = useBots()
  if (view.kind === 'new') {
    return <NewBotForm template={view.template} />
  }
  if (selectedBotId === null || detail === null) {
    return (
      <div className="flex flex-col gap-2 p-2">
        <BotDraftsList drafts={list?.drafts ?? []} />
        {(list?.drafts.length ?? 0) === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">
            {translate('components.avatar.bots.pick', 'Pick a bot in the sidebar to see its Home.')}
          </p>
        ) : null}
      </div>
    )
  }
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="bot-home-panel">
      <PanelHeader detail={detail} />
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek py-2">
        {view.kind === 'item' ? (
          <BotItemView detail={item} statusLabel={statusLabel} />
        ) : view.kind === 'settings' ? (
          <BotSettingsView detail={detail} />
        ) : (
          <HomeView detail={detail} />
        )}
      </div>
    </div>
  )
}
