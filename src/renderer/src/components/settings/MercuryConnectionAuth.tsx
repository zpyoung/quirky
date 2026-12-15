import { useEffect, useRef, useState } from 'react'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useClipboardTextCopyFeedback } from '@/hooks/use-clipboard-text-copy-feedback'
import { translate } from '@/i18n/i18n'
import {
  beginMercuryLogin,
  cancelMercuryLogin,
  finishMercuryLogin
} from '@/runtime/use-mercury-connections'
import {
  mercuryProvider,
  type MercuryAccount,
  type MercuryLogin,
  type MercuryProvider
} from '../../../../shared/mercury-connections'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

type Props = {
  provider: MercuryProvider
  host: RuntimeClientTarget
  accountId: string
  onAccountChange: (accountId: string) => void
  accounts: readonly MercuryAccount[]
  accountsLoading: boolean
  accountsError: string | null
  onRefreshAccounts: () => void
  onAccountConnected: (account: MercuryAccount) => void
  apiKey: string
  onApiKeyChange: (apiKey: string) => void
  isSaved: boolean
  isActive: boolean
  fingerprint: string | null
  busy: boolean
  onDisconnect: () => void
  apiKeyInputRef: React.RefObject<HTMLInputElement | null>
  /** Incrementing this token opens device sign-in (used by the Reconnect banner action). */
  reconnectSignal: number
}

export function MercuryConnectionAuth({
  provider,
  host,
  accountId,
  onAccountChange,
  accounts,
  accountsLoading,
  accountsError,
  onRefreshAccounts,
  onAccountConnected,
  apiKey,
  onApiKeyChange,
  isSaved,
  isActive,
  fingerprint,
  busy,
  onDisconnect,
  apiKeyInputRef,
  reconnectSignal
}: Props): React.JSX.Element {
  const config = mercuryProvider(provider)
  const [login, setLogin] = useState<MercuryLogin | null>(null)
  const [loginPending, setLoginPending] = useState(false)
  const [loginError, setLoginError] = useState<string | null>(null)
  const [authNote, setAuthNote] = useState<string | null>(null)
  const activeLoginRef = useRef<{ id: string; provider: MercuryProvider } | null>(null)
  const loginAttempt = useRef(0)
  const mountedRef = useRef(true)
  const { copyText, status: copyStatus } = useClipboardTextCopyFeedback(login?.code ?? '')

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      const pending = activeLoginRef.current
      if (pending) {
        activeLoginRef.current = null
        void cancelMercuryLogin(host, pending.id).catch(() => {})
      }
    }
  }, [host])

  const startLoginRef = useRef<() => void>(() => {})

  const startLogin = (): void => {
    if (provider === 'qwen-oauth') {
      onRefreshAccounts()
      return
    }
    if (loginPending) {
      return
    }
    setLoginPending(true)
    setLoginError(null)
    setAuthNote(null)
    const loginProvider = provider
    const attempt = ++loginAttempt.current
    void beginMercuryLogin(host, loginProvider)
      .then((started) => {
        if (!mountedRef.current || attempt !== loginAttempt.current) {
          void cancelMercuryLogin(host, started.id).catch(() => {})
          return
        }
        activeLoginRef.current = { id: started.id, provider: loginProvider }
        setLogin(started)
        return finishMercuryLogin(host, started.id).then((account) => {
          if (!mountedRef.current || activeLoginRef.current?.id !== started.id) {
            return
          }
          activeLoginRef.current = null
          setLogin(null)
          setLoginPending(false)
          setAuthNote(
            translate(
              'components.mercury-connection.accountConnected',
              'Account connected. Review changes before using it.'
            )
          )
          onAccountConnected(account)
        })
      })
      .catch((caught: unknown) => {
        if (!mountedRef.current || attempt !== loginAttempt.current) {
          return
        }
        activeLoginRef.current = null
        setLogin(null)
        setLoginPending(false)
        setLoginError(caught instanceof Error ? caught.message : String(caught))
      })
  }
  startLoginRef.current = startLogin

  const lastReconnectRef = useRef(reconnectSignal)
  useEffect(() => {
    if (reconnectSignal !== lastReconnectRef.current) {
      lastReconnectRef.current = reconnectSignal
      startLoginRef.current()
    }
  }, [reconnectSignal])

  const cancelLogin = (): void => {
    loginAttempt.current++
    const pending = activeLoginRef.current
    if (!pending) {
      setLogin(null)
      setLoginPending(false)
      return
    }
    activeLoginRef.current = null
    setLogin(null)
    setLoginPending(false)
    void cancelMercuryLogin(host, pending.id).catch(() => {})
  }

  if (config.kind === 'account') {
    const hasMissingActive =
      isActive && accountId !== '' && !accounts.some((account) => account.id === accountId)
    const selectItems = hasMissingActive
      ? [{ id: accountId, label: accountId }, ...accounts]
      : accounts

    if (provider === 'qwen-oauth') {
      return (
        <div className="space-y-2">
          {accountsLoading && selectItems.length === 0 ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
              <LoadingSpinner className="size-3" />
              {translate(
                'components.mercury-connection.checkingQwen',
                'Checking Qwen CLI sign-in…'
              )}
            </p>
          ) : selectItems.length === 0 ? (
            <div
              className="space-y-2 rounded-md border border-border bg-muted/30 p-3"
              data-testid="mercury-connection-empty"
            >
              <p className="text-sm font-medium text-foreground">
                {translate('components.mercury-connection.qwenEmptyTitle', 'No Qwen CLI account')}
              </p>
              <p className="text-xs text-muted-foreground">
                {translate(
                  'components.mercury-connection.qwenEmptyBody',
                  'Qwen uses a CLI-connected account rather than a device code. Run qwen in a terminal on this host, then check again.'
                )}
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || accountsLoading}
                onClick={onRefreshAccounts}
              >
                {translate('components.mercury-connection.connectQwen', 'Check Qwen CLI')}
              </Button>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="mercury-connection-account">
                {translate('components.mercury-connection.account', 'Account')}
              </Label>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={accountId}
                  disabled={busy}
                  onValueChange={(value) => {
                    setAuthNote(null)
                    onAccountChange(value)
                  }}
                >
                  <SelectTrigger id="mercury-connection-account" size="sm" className="min-w-48">
                    <SelectValue
                      placeholder={translate(
                        'components.mercury-connection.chooseAccount',
                        'Choose an account…'
                      )}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {selectItems.map((account) => (
                      <SelectItem key={account.id} value={account.id}>
                        {account.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || accountsLoading}
                  onClick={onRefreshAccounts}
                >
                  {translate('components.mercury-connection.refreshQwen', 'Refresh Qwen CLI')}
                </Button>
                {isSaved || isActive ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={onDisconnect}>
                    {translate('components.mercury-connection.disconnect', 'Disconnect')}
                  </Button>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                {translate(
                  'components.mercury-connection.qwenAccountHint',
                  'Only the selected account will be used. Disconnecting removes Avatar’s saved link without changing your Qwen CLI login.'
                )}
              </p>
            </div>
          )}
          {accountsError ? (
            <p role="alert" className="text-xs text-destructive">
              {accountsError}
            </p>
          ) : null}
        </div>
      )
    }

    return (
      <div className="space-y-2">
        {login ? (
          <div
            className="space-y-2.5 rounded-md border border-border bg-muted/30 p-3"
            data-testid="mercury-connection-device-login"
          >
            <div className="space-y-0.5">
              <p className="text-sm font-medium text-foreground">
                {translate(
                  'components.mercury-connection.deviceLoginTitle',
                  'Sign in to {{provider}}',
                  { provider: config.label }
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {translate(
                  'components.mercury-connection.deviceLoginHint',
                  'Open the sign-in page, enter the code below, and approve access.'
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-xs text-foreground">
                {login.url}
              </span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void window.api.shell.openUrl(login.url)}
              >
                <ExternalLink />
                {translate('components.mercury-connection.openSignIn', 'Open')}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code
                data-testid="mercury-device-code"
                className="rounded bg-muted px-2 py-1 font-mono text-xs font-semibold text-foreground"
              >
                {login.code}
              </code>
              <Button size="xs" variant="outline" onClick={() => void copyText()}>
                {copyStatus === 'copied' ? <Check /> : <Copy />}
                {copyStatus === 'copied'
                  ? translate('components.mercury-connection.copiedCode', 'Copied')
                  : translate('components.mercury-connection.copyCode', 'Copy code')}
              </Button>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span
                className="flex items-center gap-1.5 text-xs text-muted-foreground"
                role="status"
              >
                <LoadingSpinner className="size-3" />
                {translate(
                  'components.mercury-connection.waitingForAuth',
                  'Waiting for authorization…'
                )}
              </span>
              <Button size="xs" variant="ghost" onClick={cancelLogin}>
                {translate('components.mercury-profile.cancel', 'Cancel')}
              </Button>
            </div>
          </div>
        ) : accountsLoading && selectItems.length === 0 ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <LoadingSpinner className="size-3" />
            {translate(
              'components.mercury-connection.checkingAccounts',
              'Checking saved {{provider}} accounts…',
              { provider: config.label }
            )}
          </p>
        ) : selectItems.length === 0 ? (
          <div
            className="space-y-2 rounded-md border border-border bg-muted/30 p-3"
            data-testid="mercury-connection-empty"
          >
            <p className="text-sm font-medium text-foreground">
              {translate('components.mercury-connection.noSavedAccount', 'No saved account')}
            </p>
            <p className="text-xs text-muted-foreground">
              {translate(
                'components.mercury-connection.noSavedAccountHint',
                'Connect {{provider}} to use your account.',
                { provider: config.label }
              )}
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || loginPending}
              onClick={startLogin}
            >
              {translate(
                'components.mercury-connection.signInProvider',
                'Sign in to {{provider}}',
                {
                  provider: config.label
                }
              )}
            </Button>
          </div>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor="mercury-connection-account">
              {translate('components.mercury-connection.account', 'Account')}
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={accountId}
                disabled={busy}
                onValueChange={(value) => {
                  setAuthNote(null)
                  onAccountChange(value)
                }}
              >
                <SelectTrigger id="mercury-connection-account" size="sm" className="min-w-48">
                  <SelectValue
                    placeholder={translate(
                      'components.mercury-connection.chooseAccount',
                      'Choose an account…'
                    )}
                  />
                </SelectTrigger>
                <SelectContent>
                  {selectItems.map((account) => (
                    <SelectItem key={account.id} value={account.id}>
                      {account.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || loginPending}
                onClick={startLogin}
              >
                {translate(
                  'components.mercury-connection.signInAnother',
                  'Sign in to another account'
                )}
              </Button>
              {isSaved || isActive ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={onDisconnect}>
                  {translate('components.mercury-connection.disconnect', 'Disconnect')}
                </Button>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {(isActive ? null : authNote) ??
                translate(
                  'components.mercury-connection.accountHint',
                  'Only the selected account will be used. Disconnecting removes Avatar’s saved link.'
                )}
            </p>
          </div>
        )}
        {accountsError ? (
          <p role="alert" className="text-xs text-destructive">
            {accountsError}
          </p>
        ) : null}
        {loginError ? (
          <p role="alert" className="text-xs text-destructive">
            {loginError}
          </p>
        ) : null}
      </div>
    )
  }

  const keyPlaceholder = isSaved
    ? translate('components.mercury-connection.keySavedPlaceholder', 'Saved in Keychain')
    : config.kind === 'endpoint'
      ? translate('components.mercury-connection.keyOptionalPlaceholder', 'Optional')
      : provider === 'anthropic'
        ? 'sk-ant-…'
        : translate('components.mercury-connection.keyEnterPlaceholder', 'Enter API key')

  return (
    <div className="space-y-1.5">
      <Label htmlFor="mercury-connection-key">
        {translate('components.mercury-connection.apiKey', 'API key')}
      </Label>
      <div className="flex items-center gap-2">
        <Input
          ref={apiKeyInputRef}
          id="mercury-connection-key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={apiKey}
          placeholder={keyPlaceholder}
          className="h-8"
          disabled={busy}
          onChange={(event) => onApiKeyChange(event.target.value)}
        />
        {isSaved ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onDisconnect}>
            {translate('components.mercury-connection.disconnect', 'Disconnect')}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {isSaved
          ? isActive && fingerprint
            ? translate(
                'components.mercury-profile.keyStored',
                'A key is stored in the Keychain for this profile only (fingerprint {{fingerprint}}).',
                { fingerprint }
              )
            : translate(
                'components.mercury-connection.keyStoredDestination',
                'Stored in the Keychain for this Avatar and destination only. Mercury never sees it.'
              )
          : translate(
              'components.mercury-connection.keyMissingDestination',
              'Stored separately for this Avatar and destination. Never sent to a different provider or URL.'
            )}
      </p>
    </div>
  )
}
