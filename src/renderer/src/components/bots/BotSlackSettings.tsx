import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
import {
  SlackBindingInput,
  type BotSlackBindingInput,
  type BotSlackSettings as Settings
} from '../../../../shared/bots/bot-slack-config'
import { configureBotSlack, connectBotSlack, disconnectBotSlack } from './use-bots-state'

type Change =
  | { kind: 'binding'; input: BotSlackBindingInput | null; expectedBindingId: string | null }
  | { kind: 'disconnect'; workspaceId: string }

export function BotSlackSettings({
  botId,
  settings
}: {
  botId: string
  settings: Settings
}): React.JSX.Element {
  const { binding, connections } = settings
  const [workspace, setWorkspace] = useState(
    binding?.workspaceId ?? connections[0]?.workspaceId ?? ''
  )
  const [channel, setChannel] = useState(binding?.channelId ?? '')
  const [users, setUsers] = useState(binding?.allowedUsers.join(', ') ?? '')
  const [pending, setPending] = useState<Change | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run(action: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  const selected =
    connections.find(({ workspaceId }) => workspaceId === workspace) ?? connections[0]
  function review() {
    const parsed = SlackBindingInput.safeParse({
      workspaceId: selected?.workspaceId,
      channelId: channel.trim(),
      allowedUsers: [...new Set(users.split(/[\s,]+/).filter(Boolean))]
    })
    if (!parsed.success) {
      setError(
        translate(
          'components.avatar.bots.slack.invalid',
          'Enter a Slack channel ID and up to 100 Slack user IDs.'
        )
      )
      return
    }
    setError(null)
    setPending({ kind: 'binding', input: parsed.data, expectedBindingId: binding?.id ?? null })
  }

  return (
    <section className="flex flex-col gap-2" data-testid="bot-slack-settings">
      <h3 className="text-xs font-medium text-muted-foreground">
        {translate('auto.components.bots.BotSlackSettings.b41652cccf', 'Slack')}
      </h3>
      <p className="text-muted-foreground">
        {translate(
          'components.avatar.bots.slack.setup',
          'Install one Quirky app per workspace. Import a JSON file with botToken (chat:write, im:write) and your userToken (channels:history and/or groups:history). Invite the app to the channel.'
        )}
      </p>
      <p className="text-muted-foreground">
        {translate(
          'components.avatar.bots.slack.historyAccess',
          'Depending on its scopes, your Slack user token can read history in any public channel and in private channels you belong to. Quirky only reads channels you bind to bots.'
        )}
      </p>
      <div>
        <Button
          variant="outline"
          size="xs"
          disabled={busy}
          onClick={() => void run(connectBotSlack)}
        >
          {translate('components.avatar.bots.slack.connect', 'Import Slack credentials')}
        </Button>
      </div>
      {selected === undefined ? null : (
        <>
          <Select value={selected.workspaceId} onValueChange={setWorkspace}>
            <SelectTrigger
              className="w-full"
              aria-label={translate('components.avatar.bots.slack.workspace', 'Slack workspace')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {connections.map(({ workspaceId, ownerUserId }) => (
                <SelectItem value={workspaceId} key={workspaceId}>
                  {workspaceId} · {ownerUserId}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <label className="flex flex-col gap-1">
            {translate('components.avatar.bots.slack.channel', 'Slack channel ID')}
            <Input value={channel} onChange={(event) => setChannel(event.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            {translate(
              'components.avatar.bots.slack.senders',
              'Who may ask (Slack user IDs, separated by commas)'
            )}
            <Input value={users} onChange={(event) => setUsers(event.target.value)} />
          </label>
          <p className="text-muted-foreground">
            {translate(
              'components.avatar.bots.slack.triggers',
              'New owner posts and app mentions can start chats. Replies stay in the Slack thread. People outside the list get a private refusal when they mention the app.'
            )}
          </p>
          <div className="flex flex-wrap gap-1">
            <Button size="xs" disabled={busy} onClick={review}>
              {translate('components.avatar.bots.slack.review', 'Review access')}
            </Button>
            {binding === null ? null : (
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() =>
                  setPending({ kind: 'binding', input: null, expectedBindingId: binding.id })
                }
              >
                {translate('components.avatar.bots.slack.unbind', 'Remove binding')}
              </Button>
            )}
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => setPending({ kind: 'disconnect', workspaceId: selected.workspaceId })}
            >
              {translate('components.avatar.bots.slack.disconnect', 'Disconnect workspace')}
            </Button>
          </div>
        </>
      )}
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <Dialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setPending(null)
          }
        }}
      >
        <DialogContent surface="security">
          <DialogHeader>
            <DialogTitle>
              {translate('components.avatar.bots.slack.confirm', 'Confirm Slack access change')}
            </DialogTitle>
            <DialogDescription>
              {pending?.kind === 'disconnect'
                ? translate(
                    'components.avatar.bots.slack.disconnectConfirm',
                    'Quirky will forget the credentials for {{workspace}}, remove its bindings from every bot, and delete the associated outsider chats.',
                    { workspace: pending.workspaceId }
                  )
                : pending?.input == null
                  ? translate(
                      'components.avatar.bots.slack.unbindConfirm',
                      'This bot will stop receiving and replying to messages in its current Slack channel. Its outsider chats in that channel will be deleted.'
                    )
                  : translate(
                      'components.avatar.bots.slack.bindConfirm',
                      'These are the exact Slack settings the bot will use. Changing access ends the previous binding and deletes its outsider chats.'
                    )}
            </DialogDescription>
          </DialogHeader>
          {pending?.kind === 'binding' && pending.input !== null ? (
            <pre className="max-h-64 overflow-auto scrollbar-sleek whitespace-pre-wrap rounded-md border p-2 text-xs">
              {JSON.stringify(pending.input, null, 2)}
            </pre>
          ) : null}
          {error === null ? null : (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="secondary" disabled={busy} onClick={() => setPending(null)}>
              {translate('components.avatar.bots.cancel', 'Cancel')}
            </Button>
            <Button
              disabled={busy || pending === null}
              onClick={() => {
                if (pending === null) {
                  return
                }
                void run(async () => {
                  await (pending.kind === 'binding'
                    ? configureBotSlack(botId, pending.expectedBindingId, pending.input)
                    : disconnectBotSlack(pending.workspaceId))
                  setPending(null)
                })
              }}
            >
              {translate('components.avatar.bots.slack.save', 'Confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
