import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { BotsGetResult } from '../../../../shared/rpc-contract/bots-params'
import { BotChannelsSettings } from './BotChannelsSettings'
import { BotAssignmentTree } from './BotAssignmentTree'
import { BotDeliveriesSettings } from './BotDeliveriesSettings'
import { BotGmailSettings } from './BotGmailSettings'
import { BotReviewSettings } from './BotReviewSettings'
import { BotSlackSettings } from './BotSlackSettings'
import { BotSoulChange } from './BotSoulChange'
import { MercuryProfileControls } from '../settings/MercuryProfileControls'
import { useMercuryProfiles } from '@/runtime/use-mercury-profiles'

// bots run on this computer, so their profiles are read here
const LOCAL_HOST = { kind: 'local' } as const
import {
  clearBotSchedule,
  confirmBotSchedule,
  deleteBot,
  reviewBotMemory,
  selectBot,
  tidyBotNow,
  undoBotMemory
} from './use-bots-state'

function Group(props: {
  title: string
  children: React.ReactNode
  testId?: string
}): React.JSX.Element {
  return (
    <section className="flex flex-col gap-1.5" data-testid={props.testId}>
      <h3 className="text-xs font-medium text-muted-foreground">{props.title}</h3>
      {props.children}
    </section>
  )
}

/**
 * A bot's settings and channel access, editable by its owner: the channels it wakes on, schedule
 * (yours to confirm), soul and memory with the last tidy-ups and Undo, review, Slack and Gmail
 * access, and delete. A channel switch here is yours. An edit to SOUL.md waits here until you apply
 * or discard it, so you confirm every word.
 */
export function BotSettingsView({ detail }: { detail: BotsGetResult }): React.JSX.Element {
  const { bot } = detail
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [tidyResult, setTidyResult] = useState<string | null>(null)
  const mercury = useMercuryProfiles(LOCAL_HOST, true)

  async function confirmDelete(): Promise<void> {
    setDeleting(true)
    setDeleteError(null)
    try {
      await deleteBot(bot.id)
      selectBot(null)
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : String(error))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="flex flex-col gap-4 px-2 text-xs" data-testid="bot-settings">
      <Group title={translate('components.avatar.bots.agent', 'Agent and tools')}>
        {mercury.supported === true ? (
          <MercuryProfileControls
            target={{ role: 'bot', botId: bot.id }}
            host={LOCAL_HOST}
            profiles={mercury}
            subject={bot.name}
          />
        ) : (
          <p>
            {translate(
              'components.avatar.bots.agentLine',
              'Claude · one tool: Quirky, with the bot role. No shell, files or web; workers do that.'
            )}
          </p>
        )}
      </Group>
      <Group title={translate('components.avatar.bots.channels', 'Channels')}>
        <BotChannelsSettings bot={bot} />
      </Group>
      <Group
        title={translate('components.avatar.bots.schedule', 'Schedule')}
        testId="bot-settings-schedule"
      >
        {bot.schedule === null ? (
          <p className="text-muted-foreground">
            {translate('components.avatar.bots.noSchedule', 'No recurring runs.')}
          </p>
        ) : (
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1">
              {bot.schedule.summary}{' '}
              <code className="text-muted-foreground">{bot.schedule.rrule}</code>
            </span>
            {bot.schedule.confirmedAt === null ? (
              <Button size="xs" onClick={() => void confirmBotSchedule(bot.id)}>
                {translate('components.avatar.bots.confirmSchedule', 'Confirm schedule')}
              </Button>
            ) : null}
            <Button size="xs" variant="ghost" onClick={() => void clearBotSchedule(bot.id)}>
              {translate('components.avatar.bots.clearSchedule', 'Remove')}
            </Button>
          </div>
        )}
      </Group>
      <BotDeliveriesSettings detail={detail} />
      <BotAssignmentTree scope={{ botId: bot.id }} testId="bot-settings-assignments" />
      <Group title={translate('components.avatar.bots.soul', 'Soul')} testId="bot-settings-soul">
        <pre className="max-h-48 overflow-y-auto scrollbar-sleek whitespace-pre-wrap rounded-md bg-muted/40 p-2 font-mono text-2xs">
          {bot.instructions}
        </pre>
        {detail.soulPath == null ? null : (
          <p className="text-muted-foreground">
            {translate(
              'components.avatar.bots.soulPathHint',
              'Edit in {{path}}; changes wait here for you.',
              { path: detail.soulPath }
            )}
          </p>
        )}
        <BotSoulChange
          key={bot.id}
          botId={bot.id}
          botName={bot.name}
          pending={detail.soulPending ?? null}
        />
      </Group>
      <Group
        title={translate('components.avatar.bots.memory', 'Memory')}
        testId="bot-settings-memory"
      >
        <pre className="max-h-48 overflow-y-auto scrollbar-sleek whitespace-pre-wrap rounded-md bg-muted/40 p-2 font-mono text-2xs">
          {detail.memory}
        </pre>
        {detail.memoryProposals?.map((proposal) => (
          <div key={proposal.id} className="flex flex-col gap-1 rounded-md border p-2">
            <p className="text-muted-foreground">
              {translate(
                'components.avatar.bots.memoryProposal',
                'Memory proposal from {{sender}}',
                { sender: proposal.source }
              )}
            </p>
            <pre className="whitespace-pre-wrap break-words font-mono">{proposal.fact}</pre>
            <div className="flex gap-1">
              <Button size="xs" onClick={() => void reviewBotMemory(bot.id, proposal.id, true)}>
                {translate('components.avatar.bots.acceptMemory', 'Accept')}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void reviewBotMemory(bot.id, proposal.id, false)}
              >
                {translate('components.avatar.bots.declineMemory', 'Decline')}
              </Button>
            </div>
          </div>
        ))}
        {detail.history.map((row) => (
          <div key={row.id} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate">{row.summary}</span>
            {row.undone ? (
              <span className="text-muted-foreground">
                {translate('components.avatar.bots.undone', 'Undone')}
              </span>
            ) : (
              <Button size="xs" variant="ghost" onClick={() => void undoBotMemory(bot.id, row.id)}>
                {translate('components.avatar.bots.undo', 'Undo')}
              </Button>
            )}
          </div>
        ))}
        <div className="flex items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              void tidyBotNow(bot.id).then((result) => setTidyResult(result.result ?? null))
            }
          >
            {translate('components.avatar.bots.tidyNow', 'Tidy up now')}
          </Button>
          <span className="text-muted-foreground">
            {tidyResultText(tidyResult ?? detail.tidyUp?.lastResult ?? '')}
          </span>
        </div>
      </Group>
      {detail.reviewRepositories === undefined ? null : (
        <BotReviewSettings
          key={`review:${bot.id}`}
          botId={bot.id}
          source={bot.reviewSource ?? null}
          repositories={detail.reviewRepositories}
        />
      )}
      {detail.slack === undefined ? null : (
        <BotSlackSettings key={bot.id} botId={bot.id} settings={detail.slack} />
      )}
      {detail.gmail === undefined ? null : (
        <BotGmailSettings key={`gmail:${bot.id}`} botId={bot.id} settings={detail.gmail} />
      )}
      <Group title={translate('components.avatar.bots.danger', 'Delete')}>
        {confirmingDelete ? (
          <div className="flex flex-col gap-2">
            <p>
              {translate(
                'components.avatar.bots.deleteConfirm',
                'Delete {{name}}? Its open items and waits are canceled. Outsider channel chats are removed; its other chats stay readable. Workers it launched keep running and show in Needs you.',
                { name: bot.name }
              )}
            </p>
            {deleteError === null ? null : (
              <p role="alert" className="text-destructive">
                {deleteError}
              </p>
            )}
            <div className="flex gap-2">
              <Button
                size="xs"
                variant="destructive"
                disabled={deleting}
                onClick={() => void confirmDelete()}
              >
                {translate('components.avatar.bots.delete', 'Delete bot')}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={deleting}
                onClick={() => {
                  setDeleteError(null)
                  setConfirmingDelete(false)
                }}
              >
                {translate('components.avatar.bots.cancel', 'Cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            size="xs"
            variant="outline"
            className="self-start"
            onClick={() => setConfirmingDelete(true)}
          >
            {translate('components.avatar.bots.delete', 'Delete bot')}
          </Button>
        )}
      </Group>
    </div>
  )
}

function tidyResultText(result: string): string {
  return result === 'mercury-unmetered'
    ? translate(
        'components.avatar.bots.tidyMercuryBlocked',
        "Tidy-up waits: a Mercury bot's would be billed with no spending limit, and it never runs on Claude instead."
      )
    : result
}
