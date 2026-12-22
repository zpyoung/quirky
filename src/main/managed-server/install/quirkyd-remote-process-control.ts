/**
 * Stopping a running quirkyd on the host without taking its terminals with it.
 *
 * SIGTERM starts one bounded durable shutdown. If it outlasts this wait, preserve the
 * current owner; SIGKILL would skip flushing state and releasing the instance lock.
 */
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/ssh-remote-platform'
import {
  QUIRKYD_READINESS_FILENAME,
  QUIRKYD_PID_FILENAME,
  posixProcessAliveShellFunction
} from './quirkyd-remote-host-support'
import {
  QUIRKYD_STOP_REQUEST_FILENAME,
  QUIRKYD_STOP_REQUESTS_CAPABILITY
} from '../../../shared/quirkyd-stop-request'
import { selectQuirkydSlotRuntimeCommand } from './quirkyd-remote-runtime'

/**
 * Ask the quirkyd recorded in a version dir to stop, and wait for it to go.
 *
 * A build whose readiness advertises `health.stopRequests` is asked through the slot-local
 * request file, which only that quirkyd watches; older builds keep receiving SIGTERM. Both need
 * the readiness PID to corroborate the launcher's PID first, so a reused PID is never stopped.
 * `justLaunched` is only for this client's fixed exec launcher, including pre-readiness exits.
 */
export function stopQuirkydCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  options: { waitSeconds: number } & (
    | { justLaunched: true }
    | { justLaunched?: false; nodePath: string }
  )
): string {
  const pidFile = quotePosixShell(joinRemotePath(remoteInstallDir, QUIRKYD_PID_FILENAME))
  const readiness = quotePosixShell(joinRemotePath(remoteInstallDir, QUIRKYD_READINESS_FILENAME))
  const requestFile = quotePosixShell(
    joinRemotePath(remoteInstallDir, QUIRKYD_STOP_REQUEST_FILENAME)
  )
  const readRuntimePid = [
    `const r = JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8'));`,
    `const pid = r?.type === 'quirky_server_ready' ? r.health?.pid : null;`,
    `if (!Number.isSafeInteger(pid) || pid <= 1) process.exit(1);`,
    `const mode = r.health?.stopRequests === ${QUIRKYD_STOP_REQUESTS_CAPABILITY} ? 'request' : 'signal';`,
    `process.stdout.write(String(pid) + ':' + mode);`
  ].join(' ')
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    `pid=$(cat ${pidFile} 2>/dev/null);`,
    'case "$pid" in "" | *[!0-9]* ) echo NO_PID; exit 0;; esac;',
    'stop_mode=signal;',
    // Older launchers recorded a waiting shell, whose exit does not prove runtime exit.
    ...(options.justLaunched
      ? []
      : [
          `runtime_answer=$(${selectQuirkydSlotRuntimeCommand(host, remoteInstallDir, options.nodePath)}; ` +
            `"$quirkyd_runtime" -e ${quotePosixShell(readRuntimePid)} ${readiness} 2>/dev/null) || { echo UNKNOWN; exit 0; };`,
          '[ "$pid" = "${runtime_answer%%:*}" ] || { echo UNKNOWN; exit 0; };',
          'stop_mode=${runtime_answer#*:};'
        ]),
    'quirkyd_alive "$pid" || { echo ALREADY_EXITED; exit 0; };',
    'if [ "$stop_mode" = request ]; then',
    `( umask 077; : > ${requestFile} ) 2>/dev/null || { echo SIGNAL_FAILED; exit 0; };`,
    'else kill -TERM "$pid" 2>/dev/null || { echo SIGNAL_FAILED; exit 0; }; fi;',
    // Past here the stop may be under way, so a lost or unknown answer must keep the fence.
    'echo SIGNALED;',
    `i=0; while [ "$i" -lt ${options.waitSeconds} ]; do`,
    'quirkyd_alive "$pid" || { echo STOPPED; exit 0; };',
    'sleep 1; i=$((i + 1)); done;',
    'echo STILL_RUNNING'
  ].join(' ')
}

export type QuirkydStopOutcome =
  | 'stopped'
  | 'already-exited'
  | 'no-pid'
  | 'still-running'
  | 'signal-failed'
  /** Explicitly unknown before any stop was sent: nothing happened. */
  | 'unknown'
  /** Unknown or unparseable once a stop may have been sent: the host may still be changing. */
  | 'unconfirmed'

export function parseQuirkydStopOutcome(output: string): QuirkydStopOutcome {
  const lines = output
    .trim()
    .split(/\r?\n/u)
    .map((line) => line.trim())
  const last = lines.at(-1) ?? ''
  if (last === 'UNKNOWN' && !lines.includes('SIGNALED')) {
    return 'unknown'
  }
  switch (last) {
    case 'STOPPED':
      return 'stopped'
    case 'ALREADY_EXITED':
      return 'already-exited'
    case 'NO_PID':
      return 'no-pid'
    case 'STILL_RUNNING':
      return 'still-running'
    case 'SIGNAL_FAILED':
      return 'signal-failed'
    default:
      return 'unconfirmed'
  }
}

/** True when the port is free and a successor may bind. */
export function quirkydStopFreedTheHost(outcome: QuirkydStopOutcome): boolean {
  return outcome === 'stopped' || outcome === 'already-exited'
}
