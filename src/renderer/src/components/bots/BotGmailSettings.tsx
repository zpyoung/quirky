import React, { useId, useState } from 'react'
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
import { translate } from '@/i18n/i18n'
import {
  BotGmailBindingInput,
  BotGmailMailboxSchema,
  type BotGmailSettings as Settings
} from '../../../../shared/bots/bot-gmail-config'
import {
  configureBotGmail,
  connectBotGmail,
  disconnectBotGmail,
  grantBotGmailRecipient,
  revokeBotGmailRecipient
} from './use-bots-state'

type Change =
  | { kind: 'binding'; binding: BotGmailBindingInput | null; expectedId: string | null }
  | { kind: 'disconnect'; email: string }
  | { kind: 'grant'; email: string }

export function BotGmailSettings({
  botId,
  settings
}: {
  botId: string
  settings: Settings
}): React.JSX.Element {
  const { accountEmail, binding, sendingRules } = settings
  const [filter, setFilter] = useState({
    from: binding?.filter.from ?? '',
    to: binding?.filter.to ?? '',
    label: binding?.filter.label ?? '',
    subject: binding?.filter.subject ?? ''
  })
  const [senders, setSenders] = useState(binding?.allowedSenders.join(', ') ?? '')
  const sendersNoteId = useId()
  const [recipient, setRecipient] = useState('')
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

  function reviewBinding(): void {
    const parsed = BotGmailBindingInput.safeParse({
      accountEmail,
      filter: Object.fromEntries(
        Object.entries(filter).flatMap(([field, value]) =>
          value.trim() ? [[field, value.trim()]] : []
        )
      ),
      allowedSenders: [...new Set(senders.split(/[\s,]+/).filter(Boolean))]
    })
    if (!parsed.success) {
      setError(
        translate(
          'components.avatar.bots.gmail.invalidFilter',
          'Set at least one filter. Enter full email addresses for From, To, and Who may ask.'
        )
      )
      return
    }
    setError(null)
    setPending({ kind: 'binding', binding: parsed.data, expectedId: binding?.id ?? null })
  }

  function reviewRecipient(): void {
    const parsed = BotGmailMailboxSchema.safeParse(recipient.trim())
    if (!parsed.success) {
      setError(
        translate(
          'components.avatar.bots.gmail.invalidRecipient',
          'Enter one full recipient address.'
        )
      )
      return
    }
    setError(null)
    setPending({ kind: 'grant', email: parsed.data })
  }

  const filterLabels = {
    from: translate('components.avatar.bots.gmail.from', 'From'),
    to: translate('components.avatar.bots.gmail.to', 'To'),
    label: translate('components.avatar.bots.gmail.label', 'Gmail label'),
    subject: translate('components.avatar.bots.gmail.subject', 'Subject contains')
  }

  return (
    <section className="flex flex-col gap-2" data-testid="bot-gmail-settings">
      <h3 className="text-xs font-medium text-muted-foreground">
        {translate('auto.components.bots.BotGmailSettings.01ef7cc02b', 'Gmail')}
      </h3>
      {accountEmail === null ? (
        <>
          <p className="text-muted-foreground">
            {translate(
              'components.avatar.bots.gmail.setup',
              'Choose a Google OAuth desktop client JSON file, then authorize the Gmail mailbox in your browser. Quirky keeps the credentials on this Mac.'
            )}
          </p>
          <div>
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => void run(connectBotGmail)}
            >
              {translate('components.avatar.bots.gmail.connect', 'Connect Gmail')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="font-mono">{accountEmail}</p>
          <div className="grid grid-cols-2 gap-2">
            {(['from', 'to', 'label', 'subject'] as const).map((key) => (
              <label className="flex flex-col gap-1" key={key}>
                {filterLabels[key]}
                <Input
                  value={filter[key]}
                  onChange={({ target }) => setFilter({ ...filter, [key]: target.value })}
                />
              </label>
            ))}
          </div>
          <label className="flex flex-col gap-1">
            {translate(
              'components.avatar.bots.gmail.senders',
              'Who may ask (email addresses, separated by commas)'
            )}
            <Input
              aria-describedby={sendersNoteId}
              value={senders}
              onChange={({ target }) => setSenders(target.value)}
            />
          </label>
          <p id={sendersNoteId} className="text-muted-foreground">
            {translate(
              'components.avatar.bots.gmail.sendersNote',
              'Quirky checks that the sender’s domain authorized the message. This doesn’t prove who owns the mailbox.'
            )}
          </p>
          <div className="flex flex-wrap gap-1">
            <Button size="xs" disabled={busy} onClick={reviewBinding}>
              {translate('components.avatar.bots.gmail.review', 'Review Gmail access')}
            </Button>
            {binding === null ? null : (
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() =>
                  setPending({ kind: 'binding', binding: null, expectedId: binding.id })
                }
              >
                {translate('components.avatar.bots.gmail.unbind', 'Remove filter')}
              </Button>
            )}
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => setPending({ kind: 'disconnect', email: accountEmail })}
            >
              {translate('components.avatar.bots.gmail.disconnect', 'Disconnect Gmail')}
            </Button>
          </div>
          <p className="text-muted-foreground">
            {translate(
              'components.avatar.bots.gmail.drafts',
              'The bot drafts replies in Gmail and asks before sending. Only the exact recipients below can receive bot replies without a hold.'
            )}
          </p>
          {sendingRules.map((rule) => (
            <div className="flex items-center justify-between gap-2" key={rule.id}>
              <code className="break-all">{rule.recipient}</code>
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => void run(() => revokeBotGmailRecipient(rule.id))}
              >
                {translate('components.avatar.bots.gmail.revoke', 'Revoke')}
              </Button>
            </div>
          ))}
          <label className="flex flex-col gap-1">
            {translate('components.avatar.bots.gmail.recipient', 'Exact recipient to allow')}
            <Input
              type="email"
              value={recipient}
              onChange={({ target }) => setRecipient(target.value)}
            />
          </label>
          <div>
            <Button variant="outline" size="xs" disabled={busy} onClick={reviewRecipient}>
              {translate('components.avatar.bots.gmail.reviewRule', 'Review sending rule')}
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
              {translate('components.avatar.bots.gmail.confirm', 'Confirm Gmail change')}
            </DialogTitle>
            <DialogDescription>
              {pending?.kind === 'grant'
                ? translate(
                    'components.avatar.bots.gmail.grantConfirm',
                    'Allow this bot to send Gmail replies to {{email}} without asking each time.',
                    { email: pending.email }
                  )
                : pending?.kind === 'disconnect'
                  ? translate(
                      'components.avatar.bots.gmail.disconnectConfirm',
                      'Quirky will forget {{email}} and remove its Gmail filters from every bot.',
                      { email: pending.email }
                    )
                  : pending?.binding == null
                    ? translate(
                        'components.avatar.bots.gmail.unbindConfirm',
                        'This bot will stop reading and drafting replies in its Gmail threads.'
                      )
                    : translate(
                        'components.avatar.bots.gmail.filterConfirm',
                        'These are the exact Gmail filters and senders the bot will use. Changing them ends the previous binding.'
                      )}
            </DialogDescription>
          </DialogHeader>
          {pending?.kind === 'binding' && pending.binding !== null ? (
            <pre className="max-h-64 overflow-auto scrollbar-sleek whitespace-pre-wrap rounded-md border p-2 text-xs">
              {JSON.stringify(pending.binding, null, 2)}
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
                  if (pending.kind === 'grant') {
                    await grantBotGmailRecipient(botId, pending.email)
                    setRecipient('')
                  } else {
                    await (pending.kind === 'disconnect'
                      ? disconnectBotGmail(pending.email)
                      : configureBotGmail(botId, pending.expectedId, pending.binding))
                  }
                  setPending(null)
                })
              }}
            >
              {translate('components.avatar.bots.gmail.save', 'Confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
