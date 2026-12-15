import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { installManagedRuntime } from '@/runtime/managed-runtime-install-status'
import { protocolLabel } from '@/runtime/use-mercury-connections'
import { useMercuryRuntimeInstall } from '@/runtime/use-mercury-runtime-install'
import {
  mercuryProvider,
  type MercuryConnection,
  type MercuryConnectionSettings,
  type MercuryProvider
} from '../../../../shared/mercury-connections'
import { mercuryBlockText, type MercuryProfileStatus } from '../../../../shared/mercury-profiles'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

function formatResetTime(timestamp: number): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  const sameDay = new Date().toDateString() === date.toDateString()
  return sameDay
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      })
}

function activeConnectionSummary(active: MercuryConnection): string {
  const cfg = mercuryProvider(active.provider)
  const base = `${cfg.label} · ${active.model}`
  if (cfg.kind === 'account' && active.accountId) {
    return `${base} (${active.accountId})`
  }
  if (cfg.kind === 'endpoint' && active.endpoint) {
    return `${base} (${active.endpoint})`
  }
  return base
}

/** Shown above legacy Anthropic controls when the host/gateway lacks `quirky-native-providers-v1`. */
export function MercuryConnectionUpdateAdvice({
  host,
  local
}: {
  host: RuntimeClientTarget
  local: boolean
}): React.JSX.Element {
  const runtime = useMercuryRuntimeInstall(host, local)
  const updateAvailable =
    local &&
    runtime.kind === 'active' &&
    runtime.snapshot.kind === 'known' &&
    runtime.snapshot.state.available
  return (
    <div
      className="space-y-2 rounded-md border border-status-warning-border bg-status-warning-background p-3 text-status-warning-foreground"
      data-testid="mercury-connection-update-required"
      role="status"
    >
      <p className="text-sm font-medium">
        {translate('components.mercury-connection.updateRequiredTitle', 'Mercury update required')}
      </p>
      <p className="text-xs">
        {local
          ? translate(
              'components.mercury-connection.updateRequiredLocal',
              'Your current Anthropic connection still works. Update Mercury on this host to connect other providers.'
            )
          : translate(
              'components.mercury-connection.updateRequiredRemote',
              'Your current Anthropic connection still works. Update Mercury on the host running Avatar to connect other providers.'
            )}
      </p>
      {updateAvailable && runtime.kind === 'active' ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() => void installManagedRuntime(runtime.subject)}
        >
          {translate('components.mercury-connection.updateMercuryAction', 'Update Mercury')}
        </Button>
      ) : null}
    </div>
  )
}

/** Read-only connection summary when viewing Avatar settings from a remote/paired client. */
export function MercuryRemoteConnectionSummary({
  profile,
  connection
}: {
  profile: MercuryProfileStatus
  connection: MercuryConnectionSettings
}): React.JSX.Element {
  const { active } = connection
  const { readiness } = profile
  return (
    <div
      className="flex flex-col gap-2 border-l border-border pl-3"
      data-testid="mercury-connection-remote-summary"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card/50 px-3 py-2">
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-medium text-foreground">
            {activeConnectionSummary(active)}
          </div>
          <div className="text-2xs text-muted-foreground">
            {protocolLabel(active.protocol)} ·{' '}
            {active.billing.kind === 'flat'
              ? translate('components.mercury-connection.billingFlat', 'No per-token pricing')
              : translate('components.mercury-connection.billingToken', 'Billed per token')}
          </div>
        </div>
        <div className="flex items-center gap-2" data-testid="mercury-profile-readiness">
          <Badge variant={readiness.state === 'ready' ? 'secondary' : 'outline'}>
            {readiness.state === 'ready'
              ? translate('components.mercury-profile.ready', 'Ready')
              : translate('components.mercury-profile.blocked', 'Not running')}
          </Badge>
        </div>
      </div>
      {readiness.state === 'blocked' ? (
        <p className="text-xs text-muted-foreground">{mercuryBlockText(readiness.reason)}</p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.mercury-connection.remoteReadOnlyHint',
          'Connections, API keys, accounts, and custom endpoints can only be changed on the computer running Avatar.'
        )}
      </p>
    </div>
  )
}

/** Active connection header, readiness, fault/quota/reauthorization recovery, and busy notice. */
export function MercuryConnectionStatusBanners({
  profile,
  active,
  busyNotice,
  disabled,
  onDismissBusy,
  onReconnect
}: {
  profile: MercuryProfileStatus
  active: MercuryConnection
  busyNotice: boolean
  disabled: boolean
  onDismissBusy: () => void
  onReconnect: (provider: MercuryProvider, kind: 'account' | 'key' | 'endpoint') => void
}): React.JSX.Element {
  const activeCfg = mercuryProvider(active.provider)
  const { readiness, providerFault } = profile
  const faultReason =
    readiness.state === 'blocked' ? readiness.reason : (providerFault?.kind ?? null)
  const retryAt =
    (readiness.state === 'blocked' ? readiness.retryAt : null) ?? providerFault?.retryAt ?? null
  const resetText = retryAt ? formatResetTime(retryAt) : ''

  return (
    <>
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card/50 px-3 py-2"
        data-testid="mercury-connection-active"
      >
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-medium text-foreground">
            {activeConnectionSummary(active)}
          </div>
          <div className="text-2xs text-muted-foreground">
            {protocolLabel(active.protocol)} ·{' '}
            {active.billing.kind === 'flat'
              ? translate('components.mercury-connection.billingFlat', 'No per-token pricing')
              : translate('components.mercury-connection.billingToken', 'Billed per token')}
          </div>
        </div>
        <div className="flex items-center gap-2" data-testid="mercury-profile-readiness">
          <Badge variant={readiness.state === 'ready' ? 'secondary' : 'outline'}>
            {readiness.state === 'ready'
              ? translate('components.mercury-profile.ready', 'Ready')
              : translate('components.mercury-profile.blocked', 'Not running')}
          </Badge>
        </div>
      </div>

      {readiness.state === 'blocked' &&
      faultReason !== 'credential-rejected' &&
      faultReason !== 'credit-exhausted' &&
      faultReason !== 'rate-limited' &&
      faultReason !== 'credential-missing' ? (
        <p className="text-xs text-muted-foreground">{mercuryBlockText(readiness.reason)}</p>
      ) : null}

      {faultReason === 'credential-rejected' ? (
        <div
          className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3"
          data-testid="mercury-connection-error"
          role="alert"
        >
          <p className="text-sm font-medium text-foreground">
            {activeCfg.kind === 'account'
              ? translate(
                  'components.mercury-connection.signInExpiredTitle',
                  '{{provider}} sign-in expired',
                  { provider: activeCfg.label }
                )
              : translate(
                  'components.mercury-connection.keyRejectedTitle',
                  '{{provider}} rejected the API key',
                  { provider: activeCfg.label }
                )}
          </p>
          <p className="text-xs text-muted-foreground">
            {activeCfg.kind === 'account'
              ? translate(
                  'components.mercury-connection.signInExpiredBody',
                  'Reconnect your account, then retry the message yourself. Avatar keeps this selection without falling back.'
                )
              : translate(
                  'components.mercury-connection.keyRejectedBody',
                  'Replace the API key and confirm, then retry the message yourself. Avatar keeps this selection without falling back.'
                )}
          </p>
          <Button
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() => onReconnect(active.provider, activeCfg.kind)}
          >
            {activeCfg.kind === 'account'
              ? translate('components.mercury-connection.reconnect', 'Reconnect')
              : translate('components.mercury-connection.replaceKeyAction', 'Replace API key')}
          </Button>
        </div>
      ) : null}

      {faultReason === 'credit-exhausted' || faultReason === 'rate-limited' ? (
        <div
          className="space-y-1.5 rounded-md border border-status-warning-border bg-status-warning-background p-3 text-status-warning-foreground"
          data-testid="mercury-connection-error"
          role="status"
        >
          <p className="text-sm font-medium">
            {faultReason === 'credit-exhausted'
              ? translate(
                  'components.mercury-connection.quotaExhaustedTitle',
                  '{{provider}} quota reached',
                  { provider: activeCfg.label }
                )
              : translate(
                  'components.mercury-connection.rateLimitedTitle',
                  '{{provider}} rate limit reached',
                  { provider: activeCfg.label }
                )}
          </p>
          <p className="text-xs">
            {active.accountId
              ? translate(
                  'components.mercury-connection.quotaAccountDetail',
                  'Affected account: {{account}}. Avatar stopped without falling back to another connection. Retry the message yourself once access resumes.',
                  { account: active.accountId }
                )
              : translate(
                  'components.mercury-connection.quotaDetail',
                  'Avatar stopped without falling back to another connection. Retry the message yourself once access resumes.'
                )}
            {resetText
              ? ` ${translate('components.mercury-connection.resetsAt', 'Resets at {{time}}.', {
                  time: resetText
                })}`
              : ''}
          </p>
        </div>
      ) : null}

      {faultReason === 'credential-missing' ? (
        <div
          className="space-y-1 rounded-md border border-status-warning-border bg-status-warning-background p-3 text-status-warning-foreground"
          data-testid="mercury-connection-credential-missing"
          role="status"
        >
          <p className="text-xs">
            {activeCfg.kind === 'account'
              ? translate(
                  'components.mercury-connection.accountMissingNotice',
                  '{{provider}} is disconnected. Sign in or choose an account and confirm to reconnect.',
                  { provider: activeCfg.label }
                )
              : translate(
                  'components.mercury-connection.keyMissingNotice',
                  '{{provider}} has no saved key. Enter credentials and confirm to reconnect.',
                  { provider: activeCfg.label }
                )}
          </p>
        </div>
      ) : null}

      {busyNotice ? (
        <div
          className="flex items-start justify-between gap-2 rounded-md border border-status-warning-border bg-status-warning-background p-3 text-status-warning-foreground"
          data-testid="mercury-connection-busy"
          role="status"
        >
          <div className="space-y-1">
            <Badge
              variant="outline"
              className="border-status-warning-border text-status-warning-foreground"
            >
              {translate('components.mercury-connection.busyBadge', 'Avatar busy')}
            </Badge>
            <p className="text-xs">
              {translate(
                'components.mercury-connection.busyBody',
                'Avatar is working. Wait for the turn to finish or stop it in chat before switching. The active connection stays in place, and queued messages will wait for your review.'
              )}
            </p>
          </div>
          <Button size="xs" variant="ghost" onClick={onDismissBusy}>
            {translate('components.mercury-connection.dismiss', 'Dismiss')}
          </Button>
        </div>
      ) : null}
    </>
  )
}
