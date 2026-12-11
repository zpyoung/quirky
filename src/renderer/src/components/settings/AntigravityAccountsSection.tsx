import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { AgentIcon } from '@/lib/agent-catalog'
import {
  callAntigravityAccounts,
  editAntigravityAccount,
  refreshAntigravityAccountUsage,
  setAntigravityTerminalAutoSwitch
} from '@/runtime/runtime-antigravity-accounts-client'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useManagedRuntimeInstall } from '@/runtime/use-managed-runtime-install'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type {
  AntigravityAccountEdit,
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../shared/antigravity-account-types'
import type { ProviderRateLimits, RateLimitState } from '../../../../shared/rate-limit-types'
import { Button } from '../ui/button'
import { Label } from '../ui/label'
import { Switch } from '../ui/switch'
import { AntigravitySavedAccountRow } from './AntigravitySavedAccountRow'
import { ManagedRuntimeInstallRow } from '../managed-runtime/ManagedRuntimeInstallRow'
import { antigravityChatSignInRunning } from '@/runtime/antigravity-chat-sign-in-status'
import {
  AntigravityChatSignInRow,
  antigravityChatSignInBlocked,
  useAntigravityChatSignIn
} from './AntigravityChatSignInRow'

export function AntigravityAccountsSection({
  owner,
  target,
  label
}: {
  owner: RuntimeClientTarget
  target: AntigravityAccountTarget
  label: string
}): React.JSX.Element {
  const [state, setState] = useState<AntigravityAccountState | null>(null)
  const [usageSnapshot, setUsageSnapshot] = useState<{
    subject: string
    authMethod: string
    limits: ProviderRateLimits | null
  } | null>(null)
  const current = state?.currentAccount
  const usage =
    current?.subject === usageSnapshot?.subject && current?.authMethod === usageSnapshot?.authMethod
      ? usageSnapshot?.limits
      : null
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const mounted = useRef(true)
  const ownerKind = owner.kind
  const environmentId = owner.kind === 'environment' ? owner.environmentId : null
  const runtime = target.runtime
  const wslDistro = target.wslDistro ?? null
  // Chats run on the host itself, never in a WSL distro.
  const chats = runtime !== 'wsl'
  const chatRuntime = useManagedRuntimeInstall(owner, 'antigravity', chats)
  // A remote host's sign-in finishes from the address pasted back into its row.
  const chatSignIn = chats && chatRuntime.kind === 'active'
  const signIn = useAntigravityChatSignIn(chatSignIn ? owner : null)

  useEffect(() => {
    mounted.current = true
    let cancelled = false
    const currentOwner: RuntimeClientTarget =
      ownerKind === 'environment' && environmentId
        ? { kind: 'environment', environmentId }
        : { kind: 'local' }
    void callAntigravityAccounts(currentOwner, { runtime, wslDistro }, 'List').then(
      (next) => {
        if (!cancelled) {
          setState(next)
        }
      },
      (cause: unknown) => {
        if (!cancelled) {
          setError(
            cause instanceof Error ? cause.message : 'Antigravity accounts could not be loaded.'
          )
        }
      }
    )
    return () => {
      cancelled = true
      mounted.current = false
    }
  }, [ownerKind, environmentId, runtime, wslDistro])

  async function run(
    ...[action, accountId, edit]:
      | ['List' | 'Inspect' | 'AddCurrent' | 'Usage']
      | ['Select' | 'Remove', string]
      | ['Edit', string, AntigravityAccountEdit]
      | ['AutoSwitch', boolean]
  ) {
    if (pending.current) {
      return
    }
    pending.current = true
    setBusy(true)
    setError(null)
    try {
      if (action === 'Usage') {
        setUsageSnapshot(null)
        if (state?.terminalAccountSettings) {
          const response = await refreshAntigravityAccountUsage(owner, target)
          if (!mounted.current) {
            return
          }
          setState(response.state)
          if (response.limits.error) {
            throw new Error(response.limits.error)
          }
          const login = response.state.currentAccount
          if (!response.state.activeAccountId && login?.subject) {
            setUsageSnapshot({
              subject: login.subject,
              authMethod: login.authMethod,
              limits: response.limits
            })
          }
          return
        }
        // Older paired hosts still provide the legacy current-login readout.
        const before = await callAntigravityAccounts(owner, target, 'List')
        const snapshot = await callRuntimeRpc<{ rateLimits: RateLimitState }>(
          owner,
          'accounts.list',
          { refreshUsage: true }
        )
        const after = await callAntigravityAccounts(owner, target, 'List')
        if (mounted.current) {
          setState(after)
        }
        if (
          !before.currentAccount?.subject ||
          before.currentAccount.subject !== after.currentAccount?.subject ||
          before.currentAccount.authMethod !== after.currentAccount.authMethod
        ) {
          throw new Error('The native account changed while reading usage. Refresh usage again.')
        }
        if (mounted.current) {
          setUsageSnapshot({
            subject: before.currentAccount.subject,
            authMethod: before.currentAccount.authMethod,
            limits: snapshot.rateLimits.antigravity
          })
        }
      } else if (action === 'AutoSwitch') {
        const { enabled } = await setAntigravityTerminalAutoSwitch(owner, target, accountId)
        if (mounted.current) {
          setState((previous) => previous && { ...previous, terminalAutoSwitch: enabled })
        }
      } else {
        if (action === 'Select') {
          setUsageSnapshot(null)
        }
        const next =
          action === 'Edit'
            ? await editAntigravityAccount(owner, target, accountId, edit)
            : await callAntigravityAccounts(owner, target, action, accountId)
        if (mounted.current) {
          setState(next)
        }
      }
    } catch (cause) {
      if (
        action === 'Select' ||
        action === 'Remove' ||
        action === 'AddCurrent' ||
        action === 'Edit' ||
        (action === 'Usage' && state?.terminalAccountSettings)
      ) {
        try {
          const observed = await callAntigravityAccounts(owner, target, 'List')
          if (mounted.current) {
            setState(observed)
          }
        } catch {
          if (mounted.current) {
            setState(null)
          }
        }
      }
      if (mounted.current) {
        setError(cause instanceof Error ? cause.message : 'Antigravity account action failed.')
      }
    } finally {
      pending.current = false
      if (mounted.current) {
        setBusy(false)
      }
    }
  }

  return (
    <section id="accounts-antigravity" className="space-y-4 scroll-mt-6">
      <div className="space-y-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <AgentIcon agent="antigravity" size={16} />
          {translate('accounts.antigravity.title', 'Antigravity')}
        </h3>
        <p className="text-xs text-muted-foreground">
          {translate('accounts.antigravity.scope', 'Manage the native agy account on {{host}}.', {
            host: label
          })}
        </p>
      </div>
      <p className="text-xs text-muted-foreground">
        {translate(
          'accounts.antigravity.signIn',
          'Start agy on this host and complete its browser sign-in, then save the current account. To add a different account, use /logout in agy and sign in again.'
        )}{' '}
        <a
          className="underline"
          href="https://antigravity.google/docs/cli/install/"
          target="_blank"
          rel="noopener noreferrer"
        >
          {translate('accounts.antigravity.docs', 'Sign-in instructions')}
        </a>
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {!state && error && (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void run('List')}>
          {translate('accounts.antigravity.retry', 'Retry')}
        </Button>
      )}
      {state && (
        <div className="space-y-3">
          <p className="text-xs">
            {state.currentAccount
              ? (state.currentAccount.email ??
                translate('accounts.antigravity.identityUnknown', 'Signed-in identity unavailable'))
              : state.nativeLoginUnverified
                ? translate(
                    'accounts.antigravity.nativeLoginUnverified',
                    'Native agy sign-in not checked.'
                  )
                : translate(
                    'accounts.antigravity.signedOut',
                    'No native agy account is signed in.'
                  )}
          </p>
          {!state.nativeLoginUnverified &&
            state.selectedAccountId &&
            state.activeAccountId !== state.selectedAccountId && (
              <p className="text-xs text-destructive">
                {translate(
                  'accounts.antigravity.changed',
                  'The native account changed. Select a saved account again before launching agy.'
                )}
              </p>
            )}
          {typeof state.terminalAutoSwitch === 'boolean' && (
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <Label htmlFor="antigravity-terminal-auto-switch">
                  {translate(
                    'accounts.antigravity.autoSwitch',
                    'Automatically switch accounts for new terminals'
                  )}
                </Label>
                <p
                  id="antigravity-terminal-auto-switch-description"
                  className="text-xs text-muted-foreground"
                >
                  {translate(
                    'accounts.antigravity.autoSwitchDescription',
                    'Refresh usage for each saved agy account after turning this on. New agy terminals can use another saved login when the current one is out of quota.'
                  )}
                </p>
              </div>
              <Switch
                id="antigravity-terminal-auto-switch"
                aria-describedby="antigravity-terminal-auto-switch-description"
                disabled={busy}
                checked={state.terminalAutoSwitch}
                onCheckedChange={(enabled) => void run('AutoSwitch', enabled)}
              />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={
                busy || (!state.nativeLoginUnverified && !state.currentAccount?.identityKnown)
              }
              onClick={() => void run('AddCurrent')}
            >
              {translate('accounts.antigravity.save', 'Save current account')}
            </Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void run('Inspect')}>
              {translate('accounts.antigravity.inspect', 'Check current sign-in')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={
                busy ||
                (!state.nativeLoginUnverified && !state.currentAccount) ||
                target.runtime === 'wsl'
              }
              onClick={() => void run('Usage')}
            >
              {translate('accounts.antigravity.usage', 'Refresh usage')}
            </Button>
            {busy && (
              <Loader2
                className="size-4 animate-spin"
                aria-label={translate('accounts.antigravity.working', 'Updating account')}
              />
            )}
          </div>
          {usage && (
            <p className="text-xs text-muted-foreground">
              {usage.error ??
                translate(
                  'accounts.antigravity.usageReading',
                  'Session: {{session}} · Weekly: {{weekly}}',
                  {
                    session: usage.session ? `${Math.round(usage.session.usedPercent)}%` : '—',
                    weekly: usage.weekly ? `${Math.round(usage.weekly.usedPercent)}%` : '—'
                  }
                )}
            </p>
          )}
          {state.accounts.map((account, index) => (
            <AntigravitySavedAccountRow
              key={account.id}
              account={account}
              active={state.activeAccountId === account.id}
              selected={state.selectedAccountId === account.id}
              busy={busy}
              canEdit={state.terminalAccountSettings === true}
              canMoveUp={index > 0}
              canMoveDown={index < state.accounts.length - 1}
              onEdit={(edit) => void run('Edit', account.id, edit)}
              onSelect={() => void run('Select', account.id)}
              onRemove={() => void run('Remove', account.id)}
            />
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {translate(
          'accounts.antigravity.sessions',
          'Selection applies to new agy sessions on this host. Existing sessions may keep their previous account.'
        )}
      </p>
      {chats && chatRuntime.kind === 'active' ? (
        <div className="space-y-4">
          <ManagedRuntimeInstallRow
            observation={chatRuntime}
            agentLabel={translate('accounts.antigravity.title', 'Antigravity')}
            signInRunning={antigravityChatSignInRunning(signIn.flow)}
          >
            {(line, actions) => (
              <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
                <div className="min-w-0 grow basis-40 space-y-2">
                  <p className="text-xs text-muted-foreground">
                    {translate(
                      'settings.chat.providers.antigravityDescription',
                      'Runtime for Antigravity chats on this host.'
                    )}
                  </p>
                  {line}
                </div>
                {actions}
              </div>
            )}
          </ManagedRuntimeInstallRow>
          <AntigravityChatSignInRow
            owner={owner}
            label={label}
            description={translate(
              'accounts.antigravity.chatDescription',
              'Chats use their own Antigravity sign-in, separate from your agy account above. Sign in once on this device.'
            )}
            disabled={antigravityChatSignInBlocked(chatRuntime)}
          />
        </div>
      ) : null}
    </section>
  )
}
