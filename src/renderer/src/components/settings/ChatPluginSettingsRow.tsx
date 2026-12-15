import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type {
  ChatReleaseApi,
  ChatReleaseStatus
} from '../../../../shared/chat-plugin/chat-release-status'
import { translate } from '@/i18n/i18n'
import { Badge } from '@/components/ui/badge'
import { Button } from '../ui/button'
import { CHAT_BUNDLED_RELEASE_VERSION } from '../chat/chat-release-version'
import { readChatReleaseApi, useChatViewSelection } from '../chat-plugin/chat-view-registry'
import { CHAT_PLUGIN_SETTINGS_ROW_ID } from '../chat-plugin/open-chat-plugin-settings'
import { ChatReleaseRecoveryDialog } from './ChatReleaseRecoveryDialog'
import { SettingsSwitch } from './SettingsFormControls'

type ChatPluginSettingsRowProps = {
  settings: Pick<GlobalSettings, 'chatPluginEnabled'>
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
}

function useChatReleaseStatus(api: ChatReleaseApi | null): {
  status: ChatReleaseStatus | null
  statusError: string | null
  setStatus: (status: ChatReleaseStatus) => void
} {
  const [status, setStatusValue] = useState<ChatReleaseStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const setStatus = useCallback((next: ChatReleaseStatus) => {
    setStatusValue(next)
    setStatusError(null)
  }, [])
  useEffect(() => {
    if (!api) {
      return
    }
    let pushed = false
    let cancelled = false
    api
      .getStatus()
      .then((initial) => {
        // a push that landed first is newer than this read
        if (!cancelled && !pushed) {
          setStatus(initial)
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled && !pushed) {
          setStatusError(failureReason(cause))
        }
      })
    const unsubscribe = api.onChanged((next) => {
      pushed = true
      setStatus(next)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [api, setStatus])
  return { status, statusError, setStatus }
}

function failureReason(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** The Chat release's own entry at the top of Plugins; it renders even without the preload bridge. */
export function ChatPluginSettingsRow({
  settings,
  updateSettings
}: ChatPluginSettingsRowProps): React.JSX.Element {
  const [api] = useState(readChatReleaseApi)
  const { status, statusError, setStatus } = useChatReleaseStatus(api)
  const rendered = useChatViewSelection('tab')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [upToDate, setUpToDate] = useState(false)
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const enabled = settings.chatPluginEnabled !== false
  const effectiveVersion = status?.effective?.version ?? CHAT_BUNDLED_RELEASE_VERSION
  const bundled = !status?.effective
  const candidate = status?.candidate ?? null
  const verifying = Boolean(status?.trial)
  const failure = status?.lastFailure ?? null
  const runningFailedRelease =
    failure !== null && rendered.kind === 'view' && rendered.release !== 'bundled'
      ? rendered.release.releaseId === failure.release.releaseId
      : false
  const showError = failure !== null && runningFailedRelease
  const incompatible = failure?.reason === 'incompatible-host' && !runningFailedRelease
  const rollbackTarget = status?.rollbackTarget ?? null
  const rollbackVersion =
    rollbackTarget === null
      ? null
      : rollbackTarget === 'bundled'
        ? CHAT_BUNDLED_RELEASE_VERSION
        : rollbackTarget.version

  const run = async (
    action: (release: ChatReleaseApi) => Promise<ChatReleaseStatus>,
    { reportsUpToDate = false }: { reportsUpToDate?: boolean } = {}
  ): Promise<void> => {
    if (!api) {
      return
    }
    setBusy(true)
    setActionError(null)
    setUpToDate(false)
    try {
      const next = await action(api)
      if (mountedRef.current) {
        setStatus(next)
        setUpToDate(reportsUpToDate && !next.candidate && !next.updateError)
      }
    } catch (cause) {
      if (mountedRef.current) {
        setActionError(failureReason(cause))
      }
    } finally {
      if (mountedRef.current) {
        setBusy(false)
      }
    }
  }

  const checking = busy || Boolean(status?.checking)
  const updateError = actionError ?? status?.updateError ?? statusError
  const showCheck = status?.updateSource === 'configured' && !candidate && !verifying

  return (
    <section
      id={CHAT_PLUGIN_SETTINGS_ROW_ID}
      data-settings-row=""
      className="rounded-xl border border-border/80 bg-card p-4 text-card-foreground shadow-xs"
    >
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="text-sm font-semibold select-text">
              {translate('components.chatPlugin.plugins.name', 'Quirky Chat')}
            </h4>
            <Badge variant="outline" className="text-muted-foreground">
              {translate('components.chatPlugin.plugins.official', 'Official')}
            </Badge>
            {bundled ? (
              <Badge variant="secondary">
                {translate('components.chatPlugin.plugins.bundled', 'Bundled')}
              </Badge>
            ) : null}
            <span className="text-xs text-muted-foreground">{effectiveVersion}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {enabled
              ? translate(
                  'components.chatPlugin.plugins.scope',
                  'Enabled for desktop tabs and Avatar.'
                )
              : translate(
                  'components.chatPlugin.plugins.disabledScope',
                  'Disabled. Conversations keep running on their hosts.'
                )}
          </p>
        </div>
        <SettingsSwitch
          checked={enabled}
          ariaLabel={translate('components.chatPlugin.plugins.toggle', 'Enable Chat')}
          onChange={() => void updateSettings({ chatPluginEnabled: !enabled })}
        />
      </div>

      {verifying ? (
        <p role="status" className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {translate('components.chatPlugin.plugins.verifying', 'Verifying the Chat update…')}{' '}
          {translate(
            'components.chatPlugin.plugins.remainsActive',
            'Chat {{version}} remains active.',
            {
              version: effectiveVersion
            }
          )}
        </p>
      ) : null}

      {candidate && !verifying ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" disabled>
            {translate('components.chatPlugin.plugins.updateTo', 'Update to {{version}}', {
              version: candidate.version
            })}
          </Button>
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.chatPlugin.plugins.waitingToActivate',
              'Chat {{version}} installs when running turns and open questions settle.',
              { version: candidate.version }
            )}
          </p>
        </div>
      ) : null}

      {showCheck || rollbackVersion !== null ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {showCheck ? (
            <Button
              variant="outline"
              size="sm"
              disabled={checking}
              onClick={() =>
                void run((release) => release.checkForUpdate(), { reportsUpToDate: true })
              }
            >
              {checking ? <Loader2 className="animate-spin" /> : null}
              {translate('components.chatPlugin.plugins.checkForUpdates', 'Check for updates')}
            </Button>
          ) : null}
          {rollbackVersion !== null ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy || verifying}
              onClick={() => void run((release) => release.rollBack())}
            >
              {translate('components.chatPlugin.plugins.rollBackTo', 'Roll back to {{version}}', {
                version: rollbackVersion
              })}
            </Button>
          ) : null}
        </div>
      ) : null}

      {upToDate && !candidate && !updateError ? (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {translate('components.chatPlugin.plugins.upToDate', 'Chat is up to date.')}
        </p>
      ) : null}

      {incompatible && failure ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {translate(
            'components.chatPlugin.plugins.incompatible',
            'Chat {{version}} needs a newer Quirky.',
            {
              version: failure.release.version
            }
          )}
        </p>
      ) : null}

      {updateError ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {translate(
            'components.chatPlugin.plugins.updateFailed',
            'Couldn’t update Chat: {{reason}}',
            {
              reason: updateError
            }
          )}
        </p>
      ) : null}

      {showError && failure && api ? (
        <div
          role="alert"
          className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2"
        >
          <p className="min-w-0 flex-1 text-xs text-destructive">
            {translate(
              'components.chatPlugin.plugins.failedTitle',
              'Chat {{version}} didn’t start cleanly.',
              { version: failure.release.version }
            )}{' '}
            {translate(
              'components.chatPlugin.plugins.failedBody',
              'Reload this window with {{version}} to remove the failed version. Your agents keep running.',
              { version: effectiveVersion }
            )}
          </p>
          <Button variant="outline" size="sm" onClick={() => setRecoveryOpen(true)}>
            {translate('components.chatPlugin.plugins.reloadWith', 'Reload with Chat {{version}}', {
              version: effectiveVersion
            })}
          </Button>
          <ChatReleaseRecoveryDialog
            open={recoveryOpen}
            onOpenChange={setRecoveryOpen}
            api={api}
            failedVersion={failure.release.version}
            restoredVersion={effectiveVersion}
          />
        </div>
      ) : null}
    </section>
  )
}
