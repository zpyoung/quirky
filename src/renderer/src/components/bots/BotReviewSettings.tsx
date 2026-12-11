import { useState } from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
import {
  isSameBotReviewSelection,
  type BotReviewRepository,
  type BotReviewSource
} from '../../../../shared/bots/bot-review'
import { setBotReviewSource } from './use-bots-state'

export function BotReviewSettings({
  botId,
  source,
  repositories
}: {
  botId: string
  source: BotReviewSource | null
  repositories: BotReviewRepository[]
}): React.JSX.Element {
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const selected =
    source?.enrollment === undefined
      ? undefined
      : repositories.find((repo) => isSameBotReviewSelection(repo, source))
  const title = translate('components.avatar.bots.reviews.title', 'Hosted reviews')
  const stale = source !== null && selected === undefined

  async function select(value: string): Promise<void> {
    const repo = repositories.find(({ repoId }) => value === `repo:${repoId}`)
    if (repo === undefined && value !== 'off') {
      return
    }
    setSaving(true)
    setFailed(false)
    try {
      await setBotReviewSource(
        botId,
        repo === undefined
          ? null
          : {
              repoId: repo.repoId,
              remoteRevision: repo.remoteRevision
            }
      )
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="flex flex-col gap-1.5" data-testid="bot-review-settings">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <p className="text-muted-foreground">
        {translate(
          'components.avatar.bots.reviews.description',
          'Choose a repository to follow reviews authored by the account signed in on the bot’s host. To switch accounts, turn reviews off and choose the repository again. Review chats cannot run tools or change anything on GitHub or GitLab.'
        )}
      </p>
      <Select
        value={selected === undefined ? (stale ? '' : 'off') : `repo:${selected.repoId}`}
        onValueChange={(value) => void select(value)}
        disabled={saving}
      >
        <SelectTrigger size="sm" aria-label={title}>
          <SelectValue
            placeholder={translate(
              'components.avatar.bots.reviews.changed',
              'Choose a repository to authorize reviews again.'
            )}
          />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="off">
            {translate('components.avatar.bots.reviews.off', 'Off')}
          </SelectItem>
          {repositories.map(({ repoId, label, remote }) => (
            <SelectItem key={repoId} value={`repo:${repoId}`}>
              {label} ({remote})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {failed ? (
        <p role="alert" className="text-destructive">
          {translate(
            'components.avatar.bots.reviews.saveFailed',
            'Could not verify the review repository and signed-in account.'
          )}
        </p>
      ) : null}
    </section>
  )
}
