import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { Check, KeyRound, Loader2, ServerOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { selectExecutionHostDisplayLabel } from '@/lib/execution-host-display-label'
import { workspaceOwnerHostId } from '@/lib/workspace-row-owner-host'
import { parseExecutionHostId, toRuntimeExecutionHostId } from '../../../../shared/execution-host'
import { tailscaleReachabilityHost } from '../../../../shared/remote-runtime-tailscale-hint'
import { CalmReconnectClock } from '../../../../shared/calm-reconnect-notice'
import { useServerReconnectNotice } from './remote-server-reconnect-notices'
import type { PtyTransportRecoveryState } from './pty-transport-types'

type VisibleRecoveryPhase = Extract<
  PtyTransportRecoveryState['phase'],
  'recovering' | 'backoff' | 'disconnected'
>

export { RECONNECT_NOTICE_DELAY_MS as REMOTE_RUNTIME_RECOVERY_BANNER_DELAY_MS } from '../../../../shared/calm-reconnect-notice'

type RecoveryCause = PtyTransportRecoveryState['cause'] | 'restarting'

function RecoveryElapsed({ startedAt }: { startedAt: number }): React.JSX.Element {
  const [seconds, setSeconds] = useState(() => Math.floor((Date.now() - startedAt) / 1_000))
  useEffect(() => {
    const timer = window.setInterval(
      () => setSeconds(Math.floor((Date.now() - startedAt) / 1_000)),
      1_000
    )
    return () => window.clearInterval(timer)
  }, [startedAt])
  return (
    <div className="shrink-0 text-xs text-muted-foreground tabular-nums">
      {translate(
        'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.downFor',
        'Down for {{value0}} sec',
        { value0: seconds }
      )}
    </div>
  )
}

function recoveryDetail(cause: RecoveryCause): string {
  switch (cause) {
    case 'connection':
      return translate(
        'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.connectionDropped',
        'The connection dropped.'
      )
    case 'restarting':
      return translate(
        'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.serverRestarting',
        'The server is restarting.'
      )
    case 'stalled':
      return translate(
        'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.streamStalled',
        'The terminal stopped responding.'
      )
    case 'ended':
      return translate(
        'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.streamEnded',
        'The terminal stream closed.'
      )
    default:
      return translate(
        'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.reattaching',
        'Reattaching terminal.'
      )
  }
}

export function TerminalRemoteRuntimeReconnectBanner({
  phase,
  onReconnect,
  pairingRefused = false,
  awaitingSignIn = false,
  waiting = false,
  cause,
  hostLabel,
  startedAt,
  tailscaleHost,
  onOpenReplacedServerSettings = null
}: {
  phase: VisibleRecoveryPhase | 'connected'
  onReconnect: () => void
  /** The pane's managed server refuses this desktop and pairing again over SSH failed. */
  pairingRefused?: boolean
  /** Main refused because the SSH host is waiting for the user to sign in; it resumes after. */
  awaitingSignIn?: boolean
  waiting?: boolean
  cause?: RecoveryCause
  hostLabel?: string | null
  startedAt?: number
  tailscaleHost?: string | null
  /** Opens Settings on the pane's server when its host now runs another server: Forget, then Connect. */
  onOpenReplacedServerSettings?: (() => void) | null
}): React.JSX.Element {
  const signingIn = awaitingSignIn && !pairingRefused
  const healthy = phase === 'connected'
  const waitingForHost =
    waiting && !pairingRefused && !signingIn && !healthy && phase !== 'disconnected'
  const retrying =
    !healthy && phase !== 'disconnected' && !pairingRefused && !signingIn && !waitingForHost
  const serverReplaced = pairingRefused && onOpenReplacedServerSettings !== null
  const action = (pairingRefused && onOpenReplacedServerSettings) || onReconnect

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
      <div className="pointer-events-auto flex w-full max-w-xl items-center gap-3 rounded-md border border-border bg-card/95 px-3 py-3 text-card-foreground shadow-xs backdrop-blur-[1px]">
        <div
          className={`flex size-8 shrink-0 items-center justify-center rounded-md border ${
            healthy || retrying
              ? 'border-border bg-muted text-muted-foreground'
              : 'border-status-warning-border bg-status-warning-background text-status-warning-foreground'
          }`}
        >
          {retrying ? (
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
          ) : signingIn ? (
            <KeyRound className="size-4" />
          ) : healthy ? (
            <Check className="size-4" />
          ) : (
            <ServerOff className="size-4" />
          )}
        </div>
        <div className="min-w-0 flex-1" role="status" aria-live="polite">
          <div className="text-sm font-semibold">
            {healthy
              ? translate(
                  'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.reconnected',
                  'Reconnected'
                )
              : serverReplaced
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
                    : waitingForHost
                      ? translate(
                          'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.waitingTitle',
                          'Waiting for the server'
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
            {hostLabel ? (
              <span className="ml-2 font-normal text-muted-foreground">{hostLabel}</span>
            ) : null}
          </div>
          <div className="mt-0.5 text-xs leading-5 text-muted-foreground">
            {healthy
              ? null
              : serverReplaced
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
                    : waitingForHost
                      ? translate(
                          'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.waitingBody',
                          'Waiting for the server to respond. Reconnect to try now.'
                        )
                      : retrying
                        ? cause || startedAt !== undefined
                          ? `${recoveryDetail(cause)} ${translate('auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.retryingRemedy', 'Quirky is retrying automatically.')}`
                          : translate(
                              'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.retryingBody',
                              'Quirky is retrying automatically. This terminal will resume if the connection returns.'
                            )
                        : translate(
                            'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.disconnectedBody',
                            'Automatic retries stopped. Reconnect to resume this terminal session.'
                          )}
            {!healthy && !waitingForHost && !signingIn && !pairingRefused && tailscaleHost ? (
              <div>
                {translate(
                  'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.tailscaleHint',
                  'Check the Tailscale link:'
                )}{' '}
                <code>tailscale ping {tailscaleHost}</code>
              </div>
            ) : null}
          </div>
        </div>
        {!healthy && (!retrying || startedAt !== undefined) ? (
          <div className="flex shrink-0 flex-col items-end gap-1">
            {!retrying ? (
              <Button size="sm" onClick={action}>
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
            {startedAt !== undefined ? (
              <RecoveryElapsed key={startedAt} startedAt={startedAt} />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function DelayedRemoteRuntimeReconnectBanner({
  phase,
  awaitingSignIn,
  pairingRefused,
  waiting,
  cause,
  environmentId: transportEnvironmentId = null,
  worktreeId,
  attachmentConfirmed = false,
  visible = true,
  ...props
}: Omit<Parameters<typeof TerminalRemoteRuntimeReconnectBanner>[0], 'phase'> & {
  phase: VisibleRecoveryPhase | null
  environmentId?: string | null
  worktreeId?: string
  attachmentConfirmed?: boolean
  visible?: boolean
}): React.JSX.Element | null {
  const needsAction =
    phase !== null && (phase === 'disconnected' || awaitingSignIn || pairingRefused || waiting)
  const dedicatedAction = phase !== null && Boolean(awaitingSignIn || pairingRefused)
  const environmentId = useAppStore((state) => {
    if (transportEnvironmentId || !worktreeId) {
      return transportEnvironmentId
    }
    const host = parseExecutionHostId(workspaceOwnerHostId(state, worktreeId))
    return host?.kind === 'runtime' ? host.environmentId : null
  })
  const shared = useServerReconnectNotice(
    environmentId,
    visible && !dedicatedAction && (phase !== null || attachmentConfirmed),
    Boolean(needsAction)
  )
  const hostLabel = useAppStore((state) =>
    environmentId
      ? selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(environmentId))
      : null
  )
  const endpoint = useAppStore((state) => {
    const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
    return environment?.endpoints.find((entry) => entry.id === environment.preferredEndpointId)
      ?.endpoint
  })
  const restarting = useAppStore(
    (state) =>
      environmentId !== null && state.remoteServerUpdates.get(environmentId)?.phase === 'restarting'
  )
  const [clock] = useState(() => new CalmReconnectClock())
  const notice = useSyncExternalStore(clock.subscribe, clock.getSnapshot, () => null)
  const mode = phase === null ? 'healthy' : needsAction ? 'action' : 'recovering'
  useLayoutEffect(() => clock.setMode(mode), [clock, mode])

  if (!visible) {
    return null
  }
  const serverNotice = dedicatedAction ? null : shared.ownNotice
  if (
    !serverNotice &&
    ((!dedicatedAction && shared.quiet) || (!needsAction && notice?.shownAt == null))
  ) {
    return null
  }
  // A ready control connection is not proof that the terminal has reattached.
  if (
    phase === null &&
    (!attachmentConfirmed || (serverNotice && serverNotice.healthyAt === null))
  ) {
    return null
  }
  const sharedOutage = serverNotice?.healthyAt === null
  return (
    <TerminalRemoteRuntimeReconnectBanner
      {...props}
      phase={phase ?? 'connected'}
      cause={sharedOutage ? (restarting ? 'restarting' : 'connection') : cause}
      waiting={waiting}
      awaitingSignIn={awaitingSignIn}
      pairingRefused={pairingRefused}
      startedAt={serverNotice?.startedAt ?? notice?.startedAt}
      hostLabel={hostLabel}
      tailscaleHost={sharedOutage ? tailscaleReachabilityHost(endpoint) : undefined}
    />
  )
}
