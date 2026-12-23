import React, { Suspense, lazy, useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { BotSoulPending } from '../../../../shared/rpc-contract/bots-params'
import { applyBotSoul, discardBotSoul } from './use-bots-state'

const DiffViewer = lazy(() => import('../editor/DiffViewer'))

type Settled = 'applied' | 'discarded' | null

// the same text saved again is a new edit, so a settled change is known by hash and save time
function editKey(pending: BotSoulPending): string {
  return `${pending.hash}:${pending.detectedAt}`
}

/**
 * An edit to a bot's SOUL.md waiting for you, as a line diff against the instructions it runs on.
 * Apply makes the edit its instructions from its next run; Discard puts the file back.
 */
export function BotSoulChange(props: {
  botId: string
  botName: string
  pending: BotSoulPending | null
}): React.JSX.Element | null {
  const { botId, botName, pending } = props
  const [busy, setBusy] = useState(false)
  const [settled, setSettled] = useState<{ edit: string; outcome: Settled } | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function settle(outcome: Exclude<Settled, null>): Promise<void> {
    if (pending === null) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await (outcome === 'applied'
        ? applyBotSoul(botId, pending.hash)
        : discardBotSoul(botId, pending.hash))
      setSettled({ edit: editKey(pending), outcome })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  if (pending === null || settled?.edit === editKey(pending)) {
    if (settled === null) {
      return null
    }
    return (
      <p className="text-muted-foreground" data-testid="bot-soul-settled">
        {settled.outcome === 'applied'
          ? translate(
              'components.avatar.bots.soulApplied',
              'Applied. {{name}} uses the new instructions from its next run.',
              { name: botName }
            )
          : translate(
              'components.avatar.bots.soulDiscarded',
              'Discarded. SOUL.md is back to the instructions {{name}} runs on.',
              { name: botName }
            )}
      </p>
    )
  }

  const invalid =
    pending.error === 'empty'
      ? translate('components.avatar.bots.soulEmpty', 'SOUL.md has no instructions to apply.')
      : pending.error === 'too-long'
        ? translate(
            'components.avatar.bots.soulTooLong',
            'SOUL.md is longer than a bot’s instructions may be.'
          )
        : null

  return (
    <div className="flex flex-col gap-1.5 rounded-md border p-2" data-testid="bot-soul-change">
      <p className="text-muted-foreground">
        {translate('components.avatar.bots.soulChanged', 'SOUL.md changed on disk')}
        {' · '}
        {new Date(pending.detectedAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit'
        })}
        {' · '}
        {translate('components.avatar.bots.soulNotApplied', 'not applied yet')}
      </p>
      <div className="flex h-48 flex-col overflow-hidden rounded-md border">
        <Suspense fallback={null}>
          <DiffViewer
            modelKey={`bot-soul:${botId}:${pending.hash}`}
            originalContent={pending.current}
            modifiedContent={pending.proposed}
            language="markdown"
            filePath="SOUL.md"
            relativePath="SOUL.md"
            sideBySide={false}
            editable={false}
          />
        </Suspense>
      </div>
      {invalid === null ? null : (
        <p role="alert" className="text-destructive">
          {invalid}
        </p>
      )}
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-1">
        <Button
          size="xs"
          data-testid="bot-soul-apply"
          disabled={busy || invalid !== null}
          onClick={() => void settle('applied')}
        >
          {translate('components.avatar.bots.soulApply', 'Apply change')}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          data-testid="bot-soul-discard"
          disabled={busy}
          onClick={() => void settle('discarded')}
        >
          {translate('components.avatar.bots.soulDiscard', 'Discard')}
        </Button>
      </div>
    </div>
  )
}
