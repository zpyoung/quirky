import React, { useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import {
  BOT_CHANNEL_VALUES,
  type BotChannel,
  type BotDefinition
} from '../../../../shared/bots/bot-types'
import { updateBotChannels } from './use-bots-state'

function channelLabel(channel: BotChannel): string {
  switch (channel) {
    case 'home':
      return translate('components.avatar.bots.channelHome', 'Home')
    case 'avatar':
      return translate('components.avatar.bots.channelAvatar', 'Avatar')
    case 'timers':
      return translate('components.avatar.bots.channelTimers', 'Timers')
    case 'pull-requests':
      return translate('components.avatar.bots.channelPullRequests', 'Pull requests')
  }
}

/** The channels a bot wakes on. Switching one here is your confirmation and applies to the next event. */
export function BotChannelsSettings({ bot }: { bot: BotDefinition }): React.JSX.Element {
  const [saving, setSaving] = useState<BotChannel | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function toggle(channel: BotChannel, on: boolean): Promise<void> {
    const next = BOT_CHANNEL_VALUES.filter((value) =>
      value === channel ? on : bot.channels.includes(value)
    )
    setSaving(channel)
    setError(null)
    try {
      await updateBotChannels(bot.id, next)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setSaving(null)
    }
  }

  return (
    <div className="flex flex-col gap-1.5" data-testid="bot-settings-channels">
      {BOT_CHANNEL_VALUES.map((channel) => {
        const id = `bot-channel-${bot.id}-${channel}`
        return (
          <div key={channel} className="flex items-center gap-2">
            <Switch
              id={id}
              data-testid={`bot-channel-${channel}`}
              checked={bot.channels.includes(channel)}
              disabled={saving !== null || bot.deletedAt !== null}
              pending={saving === channel ? 'saving' : undefined}
              onCheckedChange={(on) => void toggle(channel, on)}
            />
            <label htmlFor={id} className="min-w-0 flex-1">
              {channelLabel(channel)}
              {channel === 'pull-requests' ? (
                <span className="text-muted-foreground">
                  {' · '}
                  {translate(
                    'components.avatar.bots.channelPullRequestsHint',
                    'wakes on your PRs opening, leaving draft, turning red or green, conflicts and requested changes'
                  )}
                </span>
              ) : null}
            </label>
          </div>
        )
      })}
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
