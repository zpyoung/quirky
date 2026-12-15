import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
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
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { MercuryConnectionControls } from './MercuryConnectionControls'
import {
  MercuryConnectionUpdateAdvice,
  MercuryRemoteConnectionSummary
} from './MercuryConnectionBanners'
import { MercuryLearningControls } from './MercuryLearningControls'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { mercuryProfileFor, type MercuryProfiles } from '@/runtime/use-mercury-profiles'
import { MercurySpendControls } from './MercurySpendControls'
import {
  MERCURY_MODEL_VALUES,
  mercuryBlockText,
  type MercuryEngine,
  type MercuryMigrationPreview,
  type MercuryModel,
  type MercuryProfileStatus,
  type MercuryProfileTarget,
  type MercuryResetPreview,
  type MercurySoulReview
} from '../../../../shared/mercury-profiles'
import { mercuryMigrationBlockText } from '../../../../shared/mercury-migration'
import { mercuryEngineOptions } from './mercury-engine-options'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

const LOCAL_HOST = { kind: 'local' } as const

const MODEL_LABELS: Record<MercuryModel, string> = {
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-haiku-5-5': 'Claude Haiku 5.5'
}

type Props = {
  target: MercuryProfileTarget
  host: RuntimeClientTarget
  profiles: MercuryProfiles
  /** Names the supervisor in copy: "the avatar", or a bot's name. */
  subject: string
}

/**
 * One supervisor's engine and, on Mercury, its own profile: model, API key, consent to API
 * charges, pause, archive and reset. The key is typed here and sent once; it never comes back.
 */
export function MercuryProfileControls({
  target,
  host,
  profiles,
  subject
}: Props): React.JSX.Element | null {
  const profile = mercuryProfileFor(profiles.result, target)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [reset, setReset] = useState<MercuryResetPreview | null>(null)
  const [migration, setMigration] = useState<MercuryMigrationPreview | null>(null)
  const [soul, setSoul] = useState<MercurySoulReview | null>(null)
  if (profiles.supported !== true || !profiles.result || !profile) {
    return null
  }
  const runtime = profiles.result.runtime
  const run = (method: string, params: object): void => {
    setBusy(true)
    setError(null)
    void profiles
      .change(method, params)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
      .finally(() => setBusy(false))
  }
  const askEngine = (engine: MercuryEngine): void => {
    if (engine === 'claude') {
      run('mercuryProfiles.setEngine', { target, engine })
      return
    }
    void callRuntimeRpc<MercuryMigrationPreview>(host, 'mercuryProfiles.migrationPreview', {
      target
    })
      .then(setMigration)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
  }
  const askReset = (): void => {
    void callRuntimeRpc<MercuryResetPreview>(host, 'mercuryProfiles.resetPreview', { target })
      .then(setReset)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
  }
  const askSoul = (): void => {
    void callRuntimeRpc<{ review: MercurySoulReview | null }>(host, 'mercuryProfiles.soulReview', {
      target
    })
      .then(({ review }) => setSoul(review))
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
  }
  const onMercury = profile.engine === 'mercury'
  const connection = target.role === 'avatar' ? profile.connection : undefined
  const supportsProviders = connection?.supported === true
  // the host refuses a choice of Mercury while any migration gate is shut; name the one you can act on
  const gates = profiles.migration?.blockers.filter((block) => block !== 'run-interrupted') ?? []
  const choiceBlock = gates.includes('preview-not-enrolled')
    ? 'preview-not-enrolled'
    : (gates[0] ?? null)
  const engineId =
    target.role === 'avatar' ? 'avatar-engine' : `mercury-engine-${profile.profileKey}`
  return (
    <div className="flex flex-col gap-3" data-testid={`mercury-profile-${target.role}`}>
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Label htmlFor={engineId}>
            {translate('components.mercury-profile.engine', 'Engine')}
          </Label>
          <span className="text-xs text-muted-foreground">
            {choiceBlock !== null && !onMercury
              ? mercuryMigrationBlockText(choiceBlock)
              : runtime.available
                ? supportsProviders
                  ? translate(
                      'components.mercury-profile.engineHintProviders',
                      'Claude keeps its sign-in and history. Mercury runs on its own profile and chosen provider connection.'
                    )
                  : translate(
                      'components.mercury-profile.engineHint',
                      'Claude keeps its sign-in and history. Mercury runs on its own profile and API key.'
                    )
                : runtime.reason}
          </span>
        </div>
        <Select
          value={profile.engine}
          disabled={busy}
          onValueChange={(value) => askEngine(value === 'mercury' ? 'mercury' : 'claude')}
        >
          <SelectTrigger id={engineId} size="sm" className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {mercuryEngineOptions(profiles.migration?.stage).map((option) => (
              <SelectItem
                key={option.value}
                value={option.value}
                disabled={option.value === 'mercury' && !onMercury && choiceBlock !== null}
              >
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {onMercury ? (
        connection?.supported ? (
          connection.local && host.kind === 'local' ? (
            <MercuryConnectionControls
              key={profile.profileKey}
              profile={profile}
              connection={connection}
              profiles={profiles}
              host={LOCAL_HOST}
              target={target}
              busy={busy}
              run={run}
              askReset={askReset}
            />
          ) : (
            <>
              <MercuryRemoteConnectionSummary profile={profile} connection={connection} />
              <MercurySpendControls host={host} target={target} profileKey={profile.profileKey} />
            </>
          )
        ) : (
          <>
            {connection !== undefined ? (
              <MercuryConnectionUpdateAdvice host={host} local={connection.local} />
            ) : null}
            <ProfileDetails
              profile={profile}
              consentRevision={profiles.result.consentRevision}
              busy={busy}
              apiKey={apiKey}
              setApiKey={setApiKey}
              run={run}
              target={target}
              host={host}
              askReset={askReset}
              askSoul={askSoul}
            />
          </>
        )
      ) : null}
      {onMercury ? (
        <MercuryLearningControls target={target} host={host} profiles={profiles} />
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <MigrationDialog
        preview={migration}
        subject={subject}
        supportsProviders={supportsProviders}
        close={() => setMigration(null)}
        confirm={() => {
          setMigration(null)
          run('mercuryProfiles.setEngine', { target, engine: 'mercury' })
        }}
      />
      <ResetDialog
        preview={reset}
        subject={subject}
        close={() => setReset(null)}
        confirm={(fromGeneration) => {
          setReset(null)
          run('mercuryProfiles.reset', { target, fromGeneration })
        }}
      />
      <SoulDialog
        review={soul}
        close={() => setSoul(null)}
        resolve={(choice) => {
          if (soul) {
            run('mercuryProfiles.soulResolve', { botId: soul.botId, hash: soul.hash, choice })
          }
          setSoul(null)
        }}
      />
    </div>
  )
}

type DetailsProps = {
  profile: MercuryProfileStatus
  consentRevision: number
  busy: boolean
  apiKey: string
  setApiKey: (value: string) => void
  run: (method: string, params: object) => void
  target: MercuryProfileTarget
  host: RuntimeClientTarget
  askReset: () => void
  askSoul: () => void
}

function ProfileDetails({
  profile,
  consentRevision,
  busy,
  apiKey,
  setApiKey,
  run,
  target,
  host,
  askReset,
  askSoul
}: DetailsProps): React.JSX.Element {
  const { readiness } = profile
  const consented = profile.consent?.revision === consentRevision
  return (
    <div className="flex flex-col gap-3 border-l border-border pl-3">
      <div className="flex items-center gap-2" data-testid="mercury-profile-readiness">
        <Badge variant={readiness.state === 'ready' ? 'secondary' : 'outline'}>
          {readiness.state === 'ready'
            ? translate('components.mercury-profile.ready', 'Ready')
            : translate('components.mercury-profile.blocked', 'Not running')}
        </Badge>
        {readiness.state === 'blocked' ? (
          <span className="text-xs text-muted-foreground">
            {mercuryBlockText(readiness.reason)}
          </span>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor={`mercury-model-${profile.profileKey}`}>
          {translate('components.mercury-profile.model', 'Model')}
        </Label>
        <Select
          value={profile.model}
          disabled={busy}
          onValueChange={(model) => run('mercuryProfiles.setModel', { target, model })}
        >
          <SelectTrigger id={`mercury-model-${profile.profileKey}`} size="sm" className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MERCURY_MODEL_VALUES.map((model) => (
              <SelectItem key={model} value={model}>
                {MODEL_LABELS[model]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <div className="space-y-1">
          <Label htmlFor={`mercury-key-${profile.profileKey}`}>
            {translate('components.mercury-profile.key', 'Anthropic API key')}
          </Label>
          <p className="text-xs text-muted-foreground">
            {profile.credential.present
              ? translate(
                  'components.mercury-profile.keyStored',
                  'A key is stored in the Keychain for this profile only (fingerprint {{fingerprint}}).',
                  { fingerprint: profile.credential.fingerprint ?? '' }
                )
              : translate(
                  'components.mercury-profile.keyMissing',
                  'Stored in the Keychain for this profile only. Mercury never sees it.'
                )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Input
            id={`mercury-key-${profile.profileKey}`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={apiKey}
            placeholder="sk-ant-…"
            className="h-8"
            onChange={(event) => setApiKey(event.target.value)}
          />
          <Button
            size="sm"
            disabled={busy || apiKey.trim() === ''}
            onClick={() => {
              run('mercuryProfiles.setCredential', { target, apiKey: apiKey.trim() })
              setApiKey('')
            }}
          >
            {profile.credential.present
              ? translate('components.mercury-profile.replaceKey', 'Replace')
              : translate('components.mercury-profile.saveKey', 'Save')}
          </Button>
          {profile.credential.present ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => run('mercuryProfiles.clearCredential', { target })}
            >
              {translate('components.mercury-profile.removeKey', 'Remove')}
            </Button>
          ) : null}
        </div>
      </div>
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Label htmlFor={`mercury-consent-${profile.profileKey}`}>
            {translate('components.mercury-profile.consent', 'Allow API charges')}
          </Label>
          <span className="text-xs text-muted-foreground">
            {translate(
              'components.mercury-profile.consentHint',
              'Mercury calls the Anthropic API with this key. Anthropic bills those calls to your API account, separately from any Claude plan, and Quirky can’t see your balance. Work you didn’t send runs only with your opt-in and a spending limit.'
            )}
          </span>
        </div>
        <Switch
          id={`mercury-consent-${profile.profileKey}`}
          checked={consented}
          disabled={busy}
          onCheckedChange={(accepted) =>
            run('mercuryProfiles.setConsent', { target, revision: consentRevision, accepted })
          }
        />
      </div>
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor={`mercury-paused-${profile.profileKey}`}>
          {translate('components.mercury-profile.paused', 'Pause this profile')}
        </Label>
        <Switch
          id={`mercury-paused-${profile.profileKey}`}
          checked={profile.paused}
          disabled={busy}
          onCheckedChange={(paused) => run('mercuryProfiles.setPaused', { target, paused })}
        />
      </div>
      <MercurySpendControls host={host} target={target} profileKey={profile.profileKey} />
      <div className="flex flex-wrap items-center gap-2">
        {profile.soul?.conflict ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={askSoul}>
            {translate('components.mercury-profile.reviewSoul', 'Review SOUL.md')}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            run('mercuryProfiles.setArchived', { target, archived: profile.archivedAt === null })
          }
        >
          {profile.archivedAt === null
            ? translate('components.mercury-profile.archive', 'Archive')
            : translate('components.mercury-profile.unarchive', 'Restore')}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={askReset}>
          {translate('components.mercury-profile.reset', 'Reset…')}
        </Button>
      </div>
    </div>
  )
}

function MigrationDialog({
  preview,
  subject,
  supportsProviders,
  close,
  confirm
}: {
  preview: MercuryMigrationPreview | null
  subject: string
  supportsProviders: boolean
  close: () => void
  confirm: () => void
}): React.JSX.Element {
  return (
    <Dialog open={preview !== null} onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent surface="security">
        <DialogHeader>
          <DialogTitle>
            {translate('components.mercury-profile.migrationTitle', 'Run {{subject}} on Mercury?', {
              subject
            })}
          </DialogTitle>
          <DialogDescription>
            {supportsProviders
              ? translate(
                  'components.mercury-profile.migrationBodyProviders',
                  '{{count}} Claude conversations stay readable here and are never copied. Mercury starts on a fresh store with your confirmed connection. No credentials, private memory or tool access is imported.',
                  { count: preview?.conversationsKept ?? 0 }
                )
              : translate(
                  'components.mercury-profile.migrationBody',
                  '{{count}} Claude conversations stay readable here and are never copied. Mercury starts on a fresh store with the confirmed definition and SOUL.md. No API key, private memory or tool access is imported.',
                  { count: preview?.conversationsKept ?? 0 }
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {translate('components.mercury-profile.cancel', 'Cancel')}
          </Button>
          <Button onClick={confirm}>
            {translate('components.mercury-profile.switch', 'Switch to Mercury')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ResetDialog({
  preview,
  subject,
  close,
  confirm
}: {
  preview: MercuryResetPreview | null
  subject: string
  close: () => void
  confirm: (fromGeneration: number) => void
}): React.JSX.Element {
  const unsettled = preview?.unsettled ?? 0
  const blocker =
    preview?.unsettled === null
      ? translate(
          'components.mercury-profile.resetUnreadable',
          'Quirky couldn’t read this profile’s open turns, so it won’t reset the store.'
        )
      : unsettled > 0
        ? translate(
            'components.mercury-profile.resetUnsettled',
            '{{count}} turns haven’t settled. Resolve them in the chat first; a reset never drops or resends them.',
            { count: unsettled }
          )
        : null
  return (
    <Dialog open={preview !== null} onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent surface="security">
        <DialogHeader>
          <DialogTitle>
            {translate(
              'components.mercury-profile.resetTitle',
              'Reset {{subject}}’s Mercury store?',
              {
                subject
              }
            )}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.mercury-profile.resetBody',
              'Mercury starts again on an empty store. The current store stays on disk. Its API key, memory and tool grants aren’t carried over.'
            )}
          </DialogDescription>
        </DialogHeader>
        {blocker ? (
          <p role="alert" className="text-sm text-destructive">
            {blocker}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {translate('components.mercury-profile.cancel', 'Cancel')}
          </Button>
          <Button
            disabled={blocker !== null}
            onClick={() => (preview ? confirm(preview.storeGeneration) : close())}
          >
            {translate('components.mercury-profile.resetConfirm', 'Reset store')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SoulDialog({
  review,
  close,
  resolve
}: {
  review: MercurySoulReview | null
  close: () => void
  resolve: (choice: 'keep-quirky' | 'review-mercury') => void
}): React.JSX.Element {
  return (
    <Dialog open={review !== null} onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent surface="security" scrollable>
        <DialogHeader>
          <DialogTitle>
            {translate('components.mercury-profile.soulTitle', 'Mercury’s SOUL.md changed')}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.mercury-profile.soulBody',
              'The bot runs again once you choose. Keeping the confirmed text discards Mercury’s copy; reviewing it sends Mercury’s version to the bot’s SOUL.md review, and the bot keeps the confirmed text until you apply it there.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <pre className="scrollbar-sleek max-h-64 overflow-auto rounded-md border border-border p-2 font-mono text-xs whitespace-pre-wrap">
            {review?.confirmed}
          </pre>
          <pre className="scrollbar-sleek max-h-64 overflow-auto rounded-md border border-border p-2 font-mono text-xs whitespace-pre-wrap">
            {review?.mercury}
          </pre>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => resolve('review-mercury')}>
            {translate('components.mercury-profile.soulReview', 'Review Mercury’s edit')}
          </Button>
          <Button onClick={() => resolve('keep-quirky')}>
            {translate('components.mercury-profile.soulKeep', 'Keep confirmed text')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
