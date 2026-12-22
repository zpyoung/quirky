import type { RemoteInstallTransport } from '../managed-server/install/remote-install-transport'
import {
  getProcessOutputFields,
  iterateProcessOutputLines
} from '../../shared/process-output-field-scanner'
import { parseUnameToRelayPlatform } from './remote-exec/remote-frame-protocol'
import {
  execCommand,
  isSshExecTimeout,
  isUnconfirmedSshCommandTermination
} from './remote-exec/remote-exec-command'
import { isSshSessionLimitError } from './ssh-session-limit-error'
import {
  getRemoteHostPlatform,
  SshMacArchitectureUnsupportedError,
  type RemoteHostPlatform,
  type RemoteHostPlatformId
} from './ssh-remote-platform'

const PLATFORM_PROBE_MARKER = '__QUIRKY_REMOTE_PLATFORM__'
const MAX_UNAME_FIELD_CHARS = 64
const MAX_THROWN_OUTPUT_CHARS = 200
const MAX_LOGGED_OUTPUT_CHARS = 1000

type PlatformProbeOutcome =
  | { kind: 'detected'; platform: RemoteHostPlatformId }
  | { kind: 'unsupported'; os: string; uname: string }
  | { kind: 'unparsed'; output: string }
  | { kind: 'failed'; error: unknown }

type WindowsProbeOutcome = { kind: 'windows' | 'other' } | { kind: 'failed'; error: unknown }

export async function detectRemoteHostPlatform(
  conn: RemoteInstallTransport,
  options?: { signal?: AbortSignal }
): Promise<RemoteHostPlatform | null> {
  const uname = await detectUnamePlatform(conn, options?.signal)
  if (uname.kind === 'detected') {
    return getRemoteHostPlatform(uname.platform)
  }
  if (uname.kind === 'unsupported' && uname.os === 'darwin') {
    throw new SshMacArchitectureUnsupportedError()
  }
  if (uname.kind === 'failed' && shouldAbandonAfterUnameProbe(uname.error)) {
    throw uname.error
  }
  if (uname.kind === 'unsupported') {
    console.warn(`[ssh-relay] Remote reported an unsupported platform: ${uname.uname}`)
    return null
  }
  const windows = await probeWindowsHost(conn, options?.signal)
  if (windows.kind === 'windows') {
    console.warn('[ssh-relay] Remote reported an unsupported platform: Windows')
    return null
  }
  const output = uname.kind === 'unparsed' ? uname.output : ''
  console.warn(
    `[ssh-relay] Remote platform detection failed (uname probe: ${uname.kind}). ` +
      `Remote output: "${summarizeProbeOutput(output, MAX_LOGGED_OUTPUT_CHARS)}"`
  )
  throw undetectedPlatformError(uname, windows)
}

// Why: an unconfirmed close still holds the sshd session slot, so a second
// probe only burns another exec timeout before being refused too.
function shouldAbandonAfterUnameProbe(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'AbortError') ||
    isUnconfirmedSshCommandTermination(error)
  )
}

/** Precedence: transport failure from either probe, then uname. */
function undetectedPlatformError(
  uname: Extract<PlatformProbeOutcome, { kind: 'unparsed' | 'failed' }>,
  windows: WindowsProbeOutcome
): Error {
  if (uname.kind === 'failed' && isTransportFailure(uname.error)) {
    return wrapProbeError(uname.error)
  }
  if (windows.kind === 'failed' && isTransportFailure(windows.error)) {
    return wrapProbeError(windows.error)
  }
  return uname.kind === 'failed'
    ? wrapProbeError(uname.error)
    : unrecognizedOutputError(uname.output)
}

// Why: a refused or timed-out channel explains the failure better than the
// other probe's mundane non-zero exit (e.g. "cmd.exe: not found").
function isTransportFailure(error: unknown): boolean {
  return (
    isSshSessionLimitError(error) ||
    isUnconfirmedSshCommandTermination(error) ||
    isSshExecTimeout(error)
  )
}

function wrapProbeError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error)
  return new Error(`Could not detect the remote platform: ${message}`, { cause: error })
}

function unrecognizedOutputError(output: string): Error {
  return new Error(
    `Remote platform probe returned no recognizable output. Remote output: "${summarizeProbeOutput(output, MAX_THROWN_OUTPUT_CHARS)}"`
  )
}

// Why: the marker is printed last, so the tail holds the evidence; collapsing
// CR/LF keeps a login banner from becoming a multi-line renderer message.
function summarizeProbeOutput(output: string, maxChars: number): string {
  const collapsed = output.replace(/\s+/gu, ' ').trim()
  return collapsed.length > maxChars ? `…${collapsed.slice(-maxChars)}` : collapsed
}

async function detectUnamePlatform(
  conn: RemoteInstallTransport,
  signal?: AbortSignal
): Promise<PlatformProbeOutcome> {
  try {
    // Why: Remote startup output may omit its trailing newline and must not absorb the marker.
    const command = `printf '\\n%s ' '${PLATFORM_PROBE_MARKER}'; uname -sm`
    const output = signal
      ? await execCommand(conn, command, { signal })
      : await execCommand(conn, command)
    return parseRemotePlatformOutput(output)
  } catch (error) {
    signal?.throwIfAborted()
    return { kind: 'failed', error }
  }
}

// `ver` answers under both cmd.exe and PowerShell, so a Windows host is refused by name.
async function probeWindowsHost(
  conn: RemoteInstallTransport,
  signal?: AbortSignal
): Promise<WindowsProbeOutcome> {
  try {
    const output = await execCommand(conn, 'cmd.exe /c ver', {
      wrapCommand: false,
      ...(signal ? { signal } : {})
    })
    return { kind: output.includes('Microsoft Windows') ? 'windows' : 'other' }
  } catch (error) {
    signal?.throwIfAborted()
    return { kind: 'failed', error }
  }
}

function parseRemotePlatformOutput(output: string): PlatformProbeOutcome {
  let fields: string[] | undefined
  // SSH startup noise precedes the actual tagged probe result, even if it includes the marker.
  for (const line of iterateProcessOutputLines(output)) {
    const parts = getProcessOutputFields(line, 3)
    if (parts[0] === PLATFORM_PROBE_MARKER) {
      fields = parts
    }
  }
  if (!fields || fields.length < 3) {
    return { kind: 'unparsed', output }
  }
  const [, os, arch] = fields
  const platform = parseUnameToRelayPlatform(os, arch)
  if (platform) {
    return { kind: 'detected', platform }
  }
  const osLabel = clampUnameField(os)
  return {
    kind: 'unsupported',
    os: osLabel.toLowerCase(),
    uname: `${osLabel} ${clampUnameField(arch)}`
  }
}

// Why: a single field can be kilobytes — the scanner reads up to 4096 chars.
function clampUnameField(field: string): string {
  return field.length > MAX_UNAME_FIELD_CHARS ? `${field.slice(0, MAX_UNAME_FIELD_CHARS)}…` : field
}
