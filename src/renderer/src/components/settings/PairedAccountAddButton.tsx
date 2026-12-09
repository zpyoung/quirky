import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type {
  HostAccountSignInProvider,
  HostAccountSignInState
} from '../../../../shared/host-account-sign-in'
import { isHostAccountSignInPage } from '../../../../shared/host-account-sign-in'
import { PAIRED_ACCOUNT_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../shared/account-runtime-capabilities'
import { createNonSecureContextUuid } from '../../../../shared/non-secure-context-uuid'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { HostAccountSignInAction } from '../../../../shared/rpc-contract/accounts-params'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/runtime-environment-revision'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import { Input } from '../ui/input'

type PairedTarget = Extract<RuntimeClientTarget, { kind: 'environment' }>
type Attempt = {
  id: string
  target: PairedTarget
  revision: number | undefined
  controller: AbortController
  cancelRequested: boolean
}

type SignedIn = Extract<HostAccountSignInState, { phase: 'signed-in' }>

function requestSignIn(attempt: Attempt, action: HostAccountSignInAction, signal?: AbortSignal) {
  return callRuntimeRpc<HostAccountSignInState>(attempt.target, 'accounts.hostSignIn', action, {
    expectedEnvironmentPairingRevision: attempt.revision,
    signal,
    timeoutMs: 6_000
  })
}

function delaySignInPoll(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  window.setTimeout(resolve, ms)
  return promise
}

export function PairedAccountAddButton({
  target,
  provider,
  host,
  disabled,
  onSignedIn
}: {
  target: PairedTarget
  provider: HostAccountSignInProvider
  host: string
  disabled: boolean
  onSignedIn: (state: SignedIn) => void
}): React.JSX.Element {
  const capability = useStructuredAgentSessionHostCapabilityState(
    target,
    PAIRED_ACCOUNT_SIGN_IN_RUNTIME_CAPABILITY
  )
  const attemptRef = useRef<Attempt | null>(null)
  const [state, setState] = useState<HostAccountSignInState | null>(null)
  const [code, setCode] = useState('')
  const [codeRejected, setCodeRejected] = useState(false)
  const [openFailed, setOpenFailed] = useState(false)
  useEffect(
    () => () => {
      const attempt = attemptRef.current
      if (attempt) {
        attempt.controller.abort()
        void requestSignIn(attempt, { type: 'cancel', id: attempt.id }).catch(() => {})
      }
    },
    []
  )

  const signIn = async (): Promise<void> => {
    if (attemptRef.current || capability !== 'supported') {
      return
    }
    const attempt: Attempt = {
      id: createNonSecureContextUuid(),
      target,
      revision: captureRuntimeEnvironmentRequestRevision(target.environmentId),
      controller: new AbortController(),
      cancelRequested: false
    }
    attemptRef.current = attempt
    const { id, controller } = attempt
    setState({ phase: 'starting' })
    setCode('')
    setCodeRejected(false)
    setOpenFailed(false)
    let action: HostAccountSignInAction = { type: 'start', id, provider }
    let disconnectedAt: number | null = null
    let cancelSent = false
    try {
      while (!controller.signal.aborted) {
        let next: HostAccountSignInState
        try {
          next = await requestSignIn(attempt, action, controller.signal)
          disconnectedAt = null
        } catch (error) {
          disconnectedAt ??= Date.now()
          if (error instanceof RuntimeRpcCallError || Date.now() - disconnectedAt >= 30_000) {
            throw error
          }
          await delaySignInPoll(800)
          continue
        }
        if (controller.signal.aborted) {
          return
        }
        if (next.phase === 'signed-in') {
          setState(null)
          onSignedIn(next)
          return
        }
        if (next.phase === 'cancelled' || next.phase === 'failed') {
          setState(next.phase === 'cancelled' ? null : next)
          return
        }
        if (attempt.cancelRequested && !cancelSent) {
          cancelSent = true
          action = { type: 'cancel', id }
          continue
        }
        setState(attempt.cancelRequested ? { phase: 'finishing' } : next)
        action = { type: 'status', id }
        await delaySignInPoll(1_250)
      }
    } catch {
      if (!controller.signal.aborted) {
        setState({ phase: 'failed' })
        void requestSignIn(attempt, { type: 'cancel', id }).catch(() => {})
      }
    } finally {
      if (attemptRef.current === attempt) {
        attemptRef.current = null
      }
    }
  }

  const cancel = (): void => {
    if (attemptRef.current) {
      attemptRef.current.cancelRequested = true
      setCode('')
      setState({ phase: 'finishing' })
    } else {
      setState(null)
    }
  }
  const prompt =
    state?.phase === 'waiting' &&
    state.prompt.provider === provider &&
    isHostAccountSignInPage(provider, state.prompt.url)
      ? state.prompt
      : null
  const providerLabel = provider === 'claude' ? 'Claude' : 'Codex'
  return (
    <>
      {capability === 'unsupported' ? (
        <span className="text-xs text-muted-foreground">
          {translate(
            'accounts.pairedSignIn.olderHost',
            'Run {{command}} on the host to add an account.',
            { command: `quirky account add --agent ${provider}` }
          )}
        </span>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={disabled || capability !== 'supported'}
          onClick={() => void signIn()}
        >
          <Plus />
          {translate('auto.components.settings.AccountsPane.b0e948a4f9', 'Add Account')}
        </Button>
      )}
      <Dialog
        open={state !== null}
        onOpenChange={(open) => {
          if (!open) {
            cancel()
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {translate('accounts.pairedSignIn.title', 'Sign in to {{provider}} on {{host}}', {
                provider: providerLabel,
                host
              })}
            </DialogTitle>
            <DialogDescription>
              {translate(
                'accounts.pairedSignIn.description',
                'The saved login stays on this host.'
              )}
            </DialogDescription>
          </DialogHeader>
          {prompt ? (
            <div className="space-y-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void window.api.shell.openUrl(prompt.url).catch(() => setOpenFailed(true))
                }}
              >
                {translate('accounts.pairedSignIn.open', 'Open sign-in page')}
              </Button>
              {openFailed ? (
                <p role="alert" className="text-sm text-destructive">
                  {translate(
                    'accounts.pairedSignIn.openFailed',
                    'The browser could not open the sign-in page.'
                  )}
                </p>
              ) : null}
              {prompt.provider === 'codex' ? (
                <p className="text-sm">
                  {translate(
                    'accounts.pairedSignIn.deviceCode',
                    'Enter this one-time code on the sign-in page:'
                  )}{' '}
                  <code className="font-mono select-all">{prompt.userCode}</code>
                </p>
              ) : (
                <form
                  className="space-y-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const attempt = attemptRef.current
                    if (!attempt || attempt.cancelRequested || !code.trim()) {
                      return
                    }
                    const submitted = code.trim()
                    setCode('')
                    setCodeRejected(false)
                    void requestSignIn(
                      attempt,
                      { type: 'submit', id: attempt.id, code: submitted },
                      attempt.controller.signal
                    ).catch(() => {
                      if (!attempt.controller.signal.aborted) {
                        setCodeRejected(true)
                      }
                    })
                  }}
                >
                  <Input
                    aria-label={translate('accounts.pairedSignIn.code', 'One-time sign-in code')}
                    placeholder={translate('accounts.pairedSignIn.code', 'One-time sign-in code')}
                    type="password"
                    autoComplete="off"
                    maxLength={2048}
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                  />
                  {codeRejected ? (
                    <p role="alert" className="text-sm text-destructive">
                      {translate(
                        'accounts.pairedSignIn.codeFailed',
                        'Could not send that code. Check the host connection and try again.'
                      )}
                    </p>
                  ) : null}
                  <Button type="submit" disabled={!code.trim()}>
                    {translate('accounts.pairedSignIn.continue', 'Continue')}
                  </Button>
                </form>
              )}
            </div>
          ) : (
            <p
              className={
                state?.phase === 'failed'
                  ? 'text-sm text-destructive'
                  : 'text-sm text-muted-foreground'
              }
              role="status"
            >
              {state?.phase === 'failed'
                ? translate(
                    'accounts.pairedSignIn.failed',
                    'Sign-in did not complete. Check that the provider CLI is installed and signed-in accounts are supported on the host.'
                  )
                : state?.phase === 'finishing'
                  ? translate('accounts.pairedSignIn.finishing', 'Finishing sign-in on the host…')
                  : translate('accounts.pairedSignIn.starting', 'Starting sign-in on the host…')}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={cancel}>
              {state?.phase === 'failed'
                ? translate('accounts.pairedSignIn.close', 'Close')
                : translate('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
