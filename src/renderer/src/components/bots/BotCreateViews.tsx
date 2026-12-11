import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { botTemplate } from '../../../../shared/bots/bot-templates'
import type { BotDraft } from '../../../../shared/bots/bot-types'
import { openBot } from './open-bot'
import { cancelBotDraft, createBot, showBotsView } from './use-bots-state'

function Words(props: { label: string; text: string }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-muted-foreground">{props.label}</span>
      <pre className="max-h-56 overflow-y-auto scrollbar-sleek whitespace-pre-wrap rounded-md bg-muted/40 p-2 font-mono text-2xs">
        {props.text}
      </pre>
    </div>
  )
}

/** A bot the avatar drafted, word for word; nothing exists until you press Create bot. */
export function BotDraftCard({ draft }: { draft: BotDraft }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = (action: () => Promise<unknown>): void => {
    setBusy(true)
    setError(null)
    void action()
      .catch((error: unknown) => setError(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(false))
  }
  if (editing) {
    return <NewBotForm template={draft.template} draft={draft} onCancel={() => setEditing(false)} />
  }
  return (
    <SecuritySurface>
      <article
        className="flex flex-col gap-2 rounded-md border border-border p-2 text-xs"
        data-testid="bot-draft-card"
      >
        <h3 className="text-sm font-medium">
          {translate('components.avatar.bots.draftTitle', 'New bot: {{name}}', {
            name: draft.name
          })}
        </h3>
        <Words
          label={translate('components.avatar.bots.instructions', 'Instructions')}
          text={draft.instructions}
        />
        <Words
          label={translate('components.avatar.bots.whoMayAsk', 'Who may ask')}
          text={translate('components.avatar.bots.youOnly', 'You only')}
        />
        <Words
          label={translate('components.avatar.bots.channels', 'Channels')}
          text={draft.channels.join(', ')}
        />
        {draft.schedule !== null ? (
          <Words
            label={translate('components.avatar.bots.schedule', 'Schedule')}
            text={`${draft.schedule.summary} (${translate('components.avatar.bots.upcoming.proposed', 'needs your confirmation')})`}
          />
        ) : null}
        {error === null ? null : (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button
            size="xs"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const { bot } = await createBot({
                  draftId: draft.id,
                  name: draft.name,
                  instructions: draft.instructions,
                  channels: draft.channels,
                  template: draft.template
                })
                openBot(bot.id)
              })
            }
          >
            {translate('components.avatar.bots.create', 'Create bot')}
          </Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => setEditing(true)}>
            {translate('components.avatar.bots.edit', 'Edit')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => run(() => cancelBotDraft(draft.id))}
          >
            {translate('components.avatar.bots.cancel', 'Cancel')}
          </Button>
        </div>
      </article>
    </SecuritySurface>
  )
}

export function BotDraftsList({ drafts }: { drafts: BotDraft[] }): React.JSX.Element | null {
  if (drafts.length === 0) {
    return null
  }
  return (
    <div className="flex flex-col gap-2">
      {drafts.map((draft) => (
        <BotDraftCard key={draft.id} draft={draft} />
      ))}
    </div>
  )
}

function cancelNewBot(): void {
  showBotsView({ kind: 'home' })
}

/** A new bot you write yourself, from a template or from scratch; it is created as shown. */
export function NewBotForm({
  template,
  draft,
  onCancel = cancelNewBot
}: {
  template: string | null
  draft?: BotDraft
  onCancel?: () => void
}): React.JSX.Element {
  const start = botTemplate(template)
  const [name, setName] = useState(draft?.name ?? start?.name ?? '')
  const [instructions, setInstructions] = useState(draft?.instructions ?? start?.instructions ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ready = name.trim().length > 0 && instructions.trim().length > 0
  const create = (): void => {
    setBusy(true)
    setError(null)
    void createBot({
      name: name.trim(),
      instructions: instructions.trim(),
      channels: draft?.channels ?? start?.channels ?? ['home', 'avatar', 'timers'],
      template: draft?.template ?? start?.key ?? null,
      ...(draft ? { draftId: draft.id } : {})
    })
      .then(({ bot }) => openBot(bot.id))
      .catch((error: unknown) => setError(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(false))
  }
  return (
    <form
      className="flex flex-col gap-2 p-2 text-xs"
      data-testid="new-bot-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (ready) {
          create()
        }
      }}
    >
      <h3 className="text-sm font-medium">{translate('components.avatar.bots.new', 'New bot')}</h3>
      <label className="flex flex-col gap-1">
        <span className="text-muted-foreground">
          {translate('components.avatar.bots.name', 'Name')}
        </span>
        <input
          className="h-7 rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
          value={name}
          maxLength={40}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-muted-foreground">
          {translate('components.avatar.bots.instructions', 'Instructions')}
        </span>
        <Textarea
          className="min-h-48 font-mono text-2xs"
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
        />
      </label>
      {start !== null && start.schedule !== null ? (
        <p className="text-muted-foreground">
          {translate(
            'components.avatar.bots.templateSchedule',
            'Proposes running {{summary}}; it waits for your confirmation in settings.',
            { summary: start.schedule.summary }
          )}
        </p>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button size="xs" type="submit" disabled={!ready || busy}>
          {translate('components.avatar.bots.create', 'Create bot')}
        </Button>
        <Button size="xs" type="button" variant="ghost" onClick={onCancel}>
          {translate('components.avatar.bots.cancel', 'Cancel')}
        </Button>
      </div>
    </form>
  )
}
