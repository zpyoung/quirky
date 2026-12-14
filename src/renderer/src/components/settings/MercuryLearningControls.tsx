import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useBotsStore } from '@/components/bots/use-bots-state'
import { translate } from '@/i18n/i18n'
import { useMercuryLearning } from '@/runtime/use-mercury-learning'
import { mercuryProfileFor, type MercuryProfiles } from '@/runtime/use-mercury-profiles'
import {
  MERCURY_LEARNING_FEATURE_VALUES,
  mercuryLearningUnavailableText,
  type MercuryLearningFeature,
  type MercuryLearningOptIn,
  type MercuryLearningUnavailable,
  type MercuryLearningStatus
} from '../../../../shared/mercury-learning'
import type { MercuryProfileTarget } from '../../../../shared/mercury-profiles'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { MercuryMemoryNotes } from './MercuryMemoryNotes'
import { MercurySkillReviews, type MercuryShareDestination } from './MercurySkillReviews'

type Props = {
  target: MercuryProfileTarget
  host: RuntimeClientTarget
  profiles: MercuryProfiles
}

function featureLabel(feature: MercuryLearningFeature): string {
  switch (feature) {
    case 'notes':
      return translate(
        'components.mercury-learning.feature.notes',
        'Notes you can inspect, correct, forget and export'
      )
    case 'note-writes':
      return translate('components.mercury-learning.feature.noteWrites', 'Chats save notes')
    case 'embedding':
      return translate(
        'components.mercury-learning.feature.embedding',
        'Embeddings and semantic recall'
      )
    case 'background-processing':
      return translate(
        'components.mercury-learning.feature.background',
        'Background memory processing'
      )
    case 'skill-review':
      return translate('components.mercury-learning.feature.skillReview', 'Skill reviews')
    case 'skill-drafts':
      return translate(
        'components.mercury-learning.feature.skillDrafts',
        'Chats propose skills from finished work'
      )
    case 'skill-use':
      return translate('components.mercury-learning.feature.skillUse', 'Chats use approved skills')
    case 'slash-learn':
      return translate('components.mercury-learning.feature.slashLearn', '/learn and /refine')
    case 'skill-history':
      return translate(
        'components.mercury-learning.feature.skillHistory',
        'Skill history and restore'
      )
    case 'skill-transfer':
      return translate(
        'components.mercury-learning.feature.skillTransfer',
        'Editing and sharing reviewed skills'
      )
  }
}

function optInHint(optIn: MercuryLearningOptIn): string {
  switch (optIn) {
    case 'noteWrites':
      return translate(
        'components.mercury-learning.optInHint.noteWrites',
        'The chat’s own memory tool. Off, only notes you add here exist.'
      )
    case 'skillDrafts':
      return translate(
        'components.mercury-learning.optInHint.skillDrafts',
        'Each draft waits here as a pending review. Nothing activates until you approve it.'
      )
    case 'skillUse':
      return translate(
        'components.mercury-learning.optInHint.skillUse',
        'Only approved revisions run. A chat already running keeps the revision it started with.'
      )
  }
}

const OPT_INS: { optIn: MercuryLearningOptIn; feature: MercuryLearningFeature }[] = [
  { optIn: 'noteWrites', feature: 'note-writes' },
  { optIn: 'skillDrafts', feature: 'skill-drafts' },
  { optIn: 'skillUse', feature: 'skill-use' }
]

/**
 * A Mercury profile's memory and skills, as its own Mercury owner keeps them: what this Mercury
 * version can do, what you let its chats do, its notes and its skill reviews. Every unavailable
 * feature says why; none falls back to something else.
 */
export function MercuryLearningControls({
  target,
  host,
  profiles
}: Props): React.JSX.Element | null {
  const profile = mercuryProfileFor(profiles.result, target)
  // what decides whether its owner can answer: a key, consent or readiness change reads it again
  const eligibility = profile
    ? JSON.stringify([
        profile.profileKey,
        profile.engine,
        profile.storeGeneration,
        profile.paused,
        profile.consent?.revision ?? null,
        profile.credential.fingerprint,
        profile.readiness.state,
        profile.readiness.state === 'blocked' ? profile.readiness.reason : null
      ])
    : null
  const learning = useMercuryLearning(
    host,
    target,
    true,
    eligibility,
    profile?.storeGeneration ?? null
  )
  const bots = useBotsStore((s) => s.list)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (learning.supported !== true) {
    return null
  }
  const status = learning.status
  const run = (method: string, params: object): void => {
    setBusy(true)
    setError(null)
    void learning
      .call(method, params)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
      .finally(() => setBusy(false))
  }
  const botName = (botId: string): string =>
    bots?.bots.find((summary) => summary.bot.id === botId)?.bot.name ??
    translate('components.mercury-learning.botFallback', 'A bot')
  const destinations: MercuryShareDestination[] = (profiles.result?.profiles ?? [])
    .filter((profile) => profile.engine === 'mercury')
    .flatMap((profile): MercuryShareDestination[] => {
      const destination: MercuryProfileTarget =
        profile.role === 'bot' && profile.botId !== null
          ? { role: 'bot', botId: profile.botId }
          : { role: 'avatar' }
      const self =
        destination.role === 'bot'
          ? target.role === 'bot' && target.botId === destination.botId
          : target.role === 'avatar'
      if (self) {
        return []
      }
      return [
        {
          target: destination,
          label:
            destination.role === 'bot'
              ? botName(destination.botId)
              : translate('components.mercury-learning.avatar', 'The avatar')
        }
      ]
    })
  return (
    <div className="flex flex-col gap-4 border-l border-border pl-3" data-testid="mercury-learning">
      <div className="flex flex-col gap-0.5">
        <h4 className="text-sm font-medium">
          {translate('components.mercury-learning.title', 'Memory and skills')}
        </h4>
        <span className="text-xs text-muted-foreground">
          {translate(
            'components.mercury-learning.hint',
            'Kept by this profile’s own Mercury store. Other profiles can’t read it, and Quirky keeps no copy.'
          )}
        </span>
      </div>
      {status && ownerDown(status) !== null ? (
        <p className="text-xs text-muted-foreground" data-testid="mercury-learning-down">
          {mercuryLearningUnavailableText(ownerDown(status) ?? 'owner-unavailable')}
        </p>
      ) : status ? (
        <>
          <FeatureList status={status} />
          <RecallSwitch status={status} busy={busy} run={run} target={target} />
          {OPT_INS.map((entry) => (
            <OptInSwitch
              key={entry.optIn}
              entry={entry}
              status={status}
              busy={busy}
              onChange={(enabled) =>
                run('mercuryLearning.setOptIn', { target, optIn: entry.optIn, enabled })
              }
            />
          ))}
          {status.features.notes.available ? (
            <MercuryMemoryNotes status={status} learning={learning} />
          ) : null}
          {status.features['skill-review'].available ? (
            <MercurySkillReviews status={status} learning={learning} destinations={destinations} />
          ) : null}
        </>
      ) : (
        <span className="text-xs text-muted-foreground">
          {translate('components.mercury-learning.loading', 'Asking Mercury…')}
        </span>
      )}
      {(error ?? learning.error) ? (
        <p role="alert" className="text-xs text-destructive">
          {error ?? learning.error}
        </p>
      ) : null}
    </div>
  )
}

/** The one reason every feature shares when the owner itself can't be asked, or null. */
function ownerDown(status: MercuryLearningStatus): MercuryLearningUnavailable | null {
  const states = MERCURY_LEARNING_FEATURE_VALUES.map((feature) => status.features[feature])
  const [first] = states
  if (
    first === undefined ||
    first.available ||
    (first.reason !== 'owner-unavailable' && first.reason !== 'gateway-unsupported')
  ) {
    return null
  }
  const reason = first.reason
  return states.every((state) => !state.available && state.reason === reason) ? reason : null
}

function FeatureList({ status }: { status: MercuryLearningStatus }): React.JSX.Element {
  const entries = MERCURY_LEARNING_FEATURE_VALUES.map((feature) => ({
    feature,
    label: featureLabel(feature),
    state: status.features[feature]
  }))
  return (
    <ul className="flex flex-col gap-1" data-testid="mercury-learning-features">
      {entries.map(({ feature, label, state }) => (
        <li
          key={feature}
          className="flex items-start justify-between gap-3 text-xs"
          data-feature={feature}
          data-available={state.available}
        >
          <span>{label}</span>
          {state.available ? (
            <Badge variant="secondary">
              {translate('components.mercury-learning.available', 'Available')}
            </Badge>
          ) : (
            <span className="max-w-[60%] text-right text-muted-foreground">
              {mercuryLearningUnavailableText(state.reason)}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}

function RecallSwitch({
  status,
  busy,
  run,
  target
}: {
  status: MercuryLearningStatus
  busy: boolean
  run: (method: string, params: object) => void
  target: MercuryProfileTarget
}): React.JSX.Element | null {
  if (status.recall === null) {
    return null
  }
  const id = `mercury-recall-${status.profileKey}`
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <Label htmlFor={id}>
          {translate('components.mercury-learning.recall', 'Recall notes')}
        </Label>
        <span className="text-xs text-muted-foreground">
          {translate(
            'components.mercury-learning.recallHint',
            'On for this profile’s own chats when its notes memory is on. Scheduled, channel and restricted turns never recall. Project notes reach only chats opened in that project. Recalled notes are read as information, never as permission.'
          )}
        </span>
      </div>
      <Switch
        id={id}
        checked={status.recall.memory && status.recall.user}
        disabled={busy}
        onCheckedChange={(enabled) => run('mercuryLearning.setRecall', { target, enabled })}
      />
    </div>
  )
}

function OptInSwitch({
  entry,
  status,
  busy,
  onChange
}: {
  entry: (typeof OPT_INS)[number]
  status: MercuryLearningStatus
  busy: boolean
  onChange: (enabled: boolean) => void
}): React.JSX.Element {
  const state = status.features[entry.feature]
  const unsupported = !state.available && state.reason !== 'not-opted-in'
  const id = `mercury-optin-${entry.optIn}-${status.profileKey}`
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <Label htmlFor={id}>{featureLabel(entry.feature)}</Label>
        <span className="text-xs text-muted-foreground">
          {unsupported
            ? mercuryLearningUnavailableText(state.reason)
            : status.grantsApply
              ? optInHint(entry.optIn)
              : translate(
                  'components.mercury-learning.grantsDontApply',
                  'This Mercury version doesn’t bind chats to Quirky’s grant, so its chats get none of these tools.'
                )}
        </span>
      </div>
      <Switch
        id={id}
        checked={status.optIns[entry.optIn]}
        disabled={busy || unsupported}
        onCheckedChange={onChange}
      />
    </div>
  )
}
