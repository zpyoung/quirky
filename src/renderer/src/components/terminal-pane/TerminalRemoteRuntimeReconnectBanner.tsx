import { useEffect, useState } from 'react'
import { KeyRound, Loader2, ServerOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { PtyTransportRecoveryState } from './pty-transport-types'

type VisibleRecoveryPhase = Extract<
  PtyTransportRecoveryState['phase'],
  'recovering' | 'backoff' | 'disconnected'
>

// Why: a resubscribe that lands on its first backoff step plus an SSH round trip is
// invisible to the user, so announcing it only flashes a banner.
export const REMOTE_RUNTIME_RECOVERY_BANNER_DELAY_MS = 1_000

/** Shows retrying recovery only once it outlasts the delay; anything needing action shows at once. */
export function useRemoteRuntimeRecoveryBannerRevealed(needsAction: boolean): boolean {
  const [revealed, setRevealed] = useState(needsAction)
  if (needsAction && !revealed) {
    setRevealed(true)
  }
  useEffect(() => {
    if (revealed) {
      return
    }
    const timer = window.setTimeout(
      () => setRevealed(true),
      REMOTE_RUNTIME_RECOVERY_BANNER_DELAY_MS
    )
    return () => window.clearTimeout(timer)
  }, [revealed])
  return revealed
}

export function TerminalRemoteRuntimeReconnectBanner({
  phase,
  onReconnect,
  pairingRefused = false,
  awaitingSignIn = false,
  onOpenReplacedServerSettings = null
}: {
  phase: VisibleRecoveryPhase
  onReconnect: () => void
  /** The pane's managed server refuses this desktop and pairing again over SSH failed. */
  pairingRefused?: boolean
  /** Main refused because the SSH host is waiting for the user to sign in; it resumes after. */
  awaitingSignIn?: boolean
  /** Opens Settings on the pane's server when its host now runs another server: Forget, then Connect. */
  onOpenReplacedServerSettings?: (() => void) | null
}): React.JSX.Element {
  const signingIn = awaitingSignIn && !pairingRefused
  const retrying = phase !== 'disconnected' && !pairingRefused && !signingIn
  const serverReplaced = pairingRefused && onOpenReplacedServerSettings !== null

  return (
    <div
      className="pointer-events-none absolute inset-x-3 bottom-3 z-30 flex justify-center"
      data-terminal-remote-runtime-reconnect-banner={
        serverReplaced
          ? 'server-replaced'
          : pairingRefused
            ? 'pairing-refused'
            : signingIn
              ? 'ssh-sign-in'
              : phase
      }
    >
      <div
        className="pointer-events-auto flex w-full max-w-xl items-center gap-3 rounded-md border border-border bg-card/95 px-3 py-3 text-card-foreground shadow-xs backdrop-blur-[1px]"
        role="status"
        aria-live="polite"
      >
        <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
          {retrying ? (
            <Loader2 className="size-4 animate-spin" />
          ) : signingIn ? (
            <KeyRound className="size-4" />
          ) : (
            <ServerOff className="size-4" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">
            {serverReplaced
              ? translate(
                  'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.serverReplacedTitle',
                  'This host runs a different Quirky server'
                )
              : pairingRefused
                ? translate(
                    'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.pairingRefusedTitle',
                    'This host no longer accepts this computer'
                  )
                : signingIn
                  ? translate(
                      'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.signInTitle',
                      'Waiting for SSH sign-in'
                    )
                  : retrying
                    ? translate(
                        'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.retryingTitle',
                        'Reconnecting to remote runtime'
                      )
                    : translate(
                        'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.disconnectedTitle',
                        'Remote runtime disconnected'
                      )}
          </div>
          <div className="mt-0.5 text-xs leading-5 text-muted-foreground">
            {serverReplaced
              ? translate(
                  'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.serverReplacedBody',
                  'Quirky connects to the host as a different SSH user, or its server was reinstalled, so reconnecting can’t restore this terminal. Forget this server in Settings, then connect the SSH host to pair with its current server.'
                )
              : pairingRefused
                ? translate(
                    'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.pairingRefusedBody',
                    "Quirky couldn't pair with it again over SSH. Nothing on the host was stopped. Reconnect to try again."
                  )
                : signingIn
                  ? translate(
                      'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.signInBody',
                      'This terminal continues by itself once you sign in to the host.'
                    )
                  : retrying
                    ? translate(
                        'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.retryingBody',
                        'Quirky is retrying automatically. This terminal will resume if the connection returns.'
                      )
                    : translate(
                        'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.disconnectedBody',
                        'Automatic retries stopped. Reconnect to resume this terminal session.'
                      )}
          </div>
        </div>
        {!retrying ? (
          <Button
            size="sm"
            onClick={serverReplaced ? (onOpenReplacedServerSettings ?? onReconnect) : onReconnect}
          >
            {serverReplaced
              ? translate(
                  'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.serverReplacedButton',
                  'Open server settings'
                )
              : signingIn
                ? translate(
                    'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.signInButton',
                    'Sign in'
                  )
                : translate(
                    'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.reconnectButton',
                    'Reconnect'
                  )}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

/** Keyed per pane: holds a retrying banner back until recovery outlasts the delay. */
export function DelayedRemoteRuntimeReconnectBanner({
  epoch,
  ...props
}: Parameters<typeof TerminalRemoteRuntimeReconnectBanner>[0] & {
  epoch: number
}): React.JSX.Element | null {
  const revealed = useRemoteRuntimeRecoveryBannerRevealed(
    props.phase === 'disconnected' || Boolean(props.awaitingSignIn) || Boolean(props.pairingRefused)
  )
  return revealed ? <TerminalRemoteRuntimeReconnectBanner key={epoch} {...props} /> : null
}
