import { runProcess } from '@quirky/process-host'
import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { NetworkProxySettings } from '../../shared/network-proxy'
import {
  antigravityCredentialFilePath,
  isAntigravityFileStorageHost
} from '../antigravity/native-credential-backend'
import { readAntigravityMacOSCredentialPresence } from '../antigravity/native-macos-credentials'
import { recordAntigravitySwitchQuota } from './antigravity-switch-quota'
import { hasReachedAppVersion, parseCliVersion } from '../../shared/app-version'
import { resolveCommandOnLocalPath } from '../ipc/command-path-resolver'
import { resolveLoginShellEnvironment } from '../startup/login-shell-environment'
import type { ProviderRateLimits, UsageRateLimitFailureKind } from '../../shared/rate-limit-types'
import {
  ANTIGRAVITY_MIN_USAGE_VERSION,
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_ARGS,
  ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
  ANTIGRAVITY_USAGE_TIMEOUT_MS,
  ANTIGRAVITY_VERSION_ARGS,
  ANTIGRAVITY_VERSION_TIMEOUT_MS,
  antigravityCommandName
} from './antigravity-usage-command'
import { parseAntigravityUsageStdout, stdoutShowsModelTurn } from './antigravity-usage-response'
import { resolveAntigravityUsageEnv } from './antigravity-usage-proxy'

import { classifyAntigravityUsageFailure } from './antigravity-usage-error'

const FAILURE_REASONS: Partial<Record<UsageRateLimitFailureKind, string>> = {
  'rate-limited':
    'Antigravity usage is not available right now. The Antigravity API is rate-limiting this account.',
  server:
    'Antigravity usage is not available right now. The Antigravity API returned a server error.'
}

const UNSUPPORTED_USAGE_COMMAND_REASON =
  'Antigravity usage is not available. This version of the Antigravity CLI answers `/usage` as a prompt instead of a command, so Quirky stopped asking rather than spend quota on it. Update `agy` and restart Quirky.'

const SIGN_IN_REASON =
  'Antigravity usage is not available. Sign in with `agy` to report this account’s quota.'
const SIGN_IN_HOLD_REASON =
  'Antigravity usage requests opened a sign-in page. Sign in with `agy`, then refresh usage in Accounts.'

type CredentialPresence = 'present' | 'absent' | 'unverified'

async function readCredentialPresence(env: NodeJS.ProcessEnv): Promise<CredentialPresence> {
  if (!isAntigravityFileStorageHost(env)) {
    const presence = await readAntigravityMacOSCredentialPresence()
    if (presence !== 'absent') {
      return presence
    }
  }
  try {
    const file = await lstat(antigravityCredentialFilePath(env.HOME || homedir()))
    return file.isFile() && (file.mode & 0o077) === 0 && file.size > 0 ? 'present' : 'unverified'
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? 'absent'
      : 'unverified'
  }
}

/**
 * Latched once agy answers the quota read with a model turn.
 *
 * Why latch instead of retrying: the evidence that this agy cannot answer `/usage` is the same
 * event that spends a turn of the user's quota. Retrying on a cadence would keep paying for the
 * same discovery, so the probe is abandoned for the rest of the process's life.
 */
let usageCommandUnsupported = false
let waitingForManualSignIn = false

/** Clears process-lifetime probe holds. Tests only. */
export function resetAntigravityUsageSupportForTests(): void {
  usageCommandUnsupported = false
  waitingForManualSignIn = false
}

export type AntigravityUsageDependencies = {
  /** Injected so tests exercise the classification without spawning agy. */
  runCommand?: typeof runProcess
  resolveCommand?: typeof resolveCommandOnLocalPath
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  platform?: NodeJS.Platform
  checkCredentialPresence?: (env: NodeJS.ProcessEnv) => Promise<CredentialPresence>
  now?: () => number
}

export type FetchAntigravityRateLimitsOptions = AntigravityUsageDependencies & {
  signal?: AbortSignal
  force?: boolean
  networkProxySettings?: NetworkProxySettings
  captureSwitchQuota?: boolean
}

function unavailable(
  message: string,
  failureKind: UsageRateLimitFailureKind,
  now: number
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: now,
    error: message,
    // Why 'unavailable' and not 'error' for every failure: an absent CLI or a signed-out account is
    // a state the user can act on, and the status bar renders it as guidance rather than as a
    // refresh that keeps failing (#7809, #14227).
    status: 'unavailable',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind }
  }
}

const SPAWN_FAILURE_REASON =
  'Antigravity usage is not available. The Antigravity CLI could not be started.'

function failed(
  message: string,
  failureKind: UsageRateLimitFailureKind,
  now: number
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: now,
    error: message,
    status: 'error',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind }
  }
}

/**
 * Reads Antigravity quota from the Antigravity CLI itself.
 *
 * Why the CLI and not the Gemini mirror it replaces: Quirky used to publish a *successful* Gemini
 * `retrieveUserQuota` read under the Antigravity provider id. That reported Gemini CLI per-model
 * buckets on a 60-minute window, so Antigravity's real pools ("Gemini Models" and "Claude and GPT
 * models", each weekly) were never shown and the weekly limit was always null (#9122, #22511). It
 * also made the segment depend on an installed `@google/gemini-cli` for token refresh, which an
 * Antigravity user has no reason to have.
 *
 * This runs on whichever machine owns execution; the caller is responsible for not asking a local
 * agy about a remote workspace's quota.
 */
export async function fetchAntigravityRateLimits(
  options: FetchAntigravityRateLimitsOptions = {}
): Promise<ProviderRateLimits> {
  const now = options.now ?? Date.now
  if (usageCommandUnsupported) {
    return unavailable(UNSUPPORTED_USAGE_COMMAND_REASON, 'usage-unavailable', now())
  }
  if (waitingForManualSignIn && !options.force) {
    return unavailable(SIGN_IN_HOLD_REASON, 'missing-credentials', now())
  }
  const run = options.runCommand ?? runProcess
  const resolve = options.resolveCommand ?? resolveCommandOnLocalPath
  const platform = options.platform ?? process.platform
  const resolveEnvironment = options.resolveEnvironment ?? (() => resolveLoginShellEnvironment())

  // Why the login shell's env: agy installs to ~/.local/bin, which is on the user's PATH but not on
  // the PATH an Electron app inherits from the window server or a desktop launcher.
  const env = { ...(await resolveEnvironment()), ...ANTIGRAVITY_PROBE_ENV }
  const command = antigravityCommandName()
  const program = await resolve(command, { platform, env })
  if (!program) {
    return unavailable(
      `Antigravity usage is not available. The Antigravity CLI (\`${command}\`) was not found on this machine.`,
      'cli-unavailable',
      now()
    )
  }

  // Recheck each read: the CLI can be replaced while Quirky runs; unsupported reads spend quota.
  let versionRun: Awaited<ReturnType<typeof runProcess>>
  try {
    versionRun = await run({
      program,
      args: ANTIGRAVITY_VERSION_ARGS,
      env,
      timeoutMs: ANTIGRAVITY_VERSION_TIMEOUT_MS,
      maxOutputBytes: ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
      signal: options.signal
    })
  } catch {
    return failed(SPAWN_FAILURE_REASON, 'cli-unavailable', now())
  }
  const version =
    versionRun.code === 0 && !versionRun.timedOut && versionRun.signal === null
      ? parseCliVersion(versionRun.stdout.trim() ? versionRun.stdout : versionRun.stderr)
      : null
  if (!version || !hasReachedAppVersion(version, ANTIGRAVITY_MIN_USAGE_VERSION)) {
    return unavailable(
      version
        ? `Antigravity usage needs agy ${ANTIGRAVITY_MIN_USAGE_VERSION} or newer (found ${version}). Update the agy CLI to show quota in the status bar.`
        : `Antigravity usage is unavailable because the agy CLI version could not be read. Update agy to ${ANTIGRAVITY_MIN_USAGE_VERSION} or newer.`,
      'usage-unavailable',
      now()
    )
  }

  const presence = await (options.checkCredentialPresence ?? readCredentialPresence)(env)
  if (presence === 'absent') {
    return unavailable(SIGN_IN_REASON, 'missing-credentials', now())
  }
  if (presence === 'unverified') {
    return unavailable(
      'Antigravity usage is not available while its credential store cannot be verified. Unlock the keychain and refresh usage.',
      'keychain-unavailable',
      now()
    )
  }

  const usageEnv = await resolveAntigravityUsageEnv(env, options.networkProxySettings)
  if (!usageEnv) {
    return unavailable(
      'Antigravity usage cannot apply this host’s system proxy rules. Configure a proxy explicitly in Quirky or the host shell.',
      'network',
      now()
    )
  }

  let result: Awaited<ReturnType<typeof runProcess>>
  try {
    result = await run({
      program,
      args: ANTIGRAVITY_USAGE_ARGS,
      env: usageEnv,
      timeoutMs: ANTIGRAVITY_USAGE_TIMEOUT_MS,
      maxOutputBytes: ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
      signal: options.signal
    })
  } catch {
    return failed(SPAWN_FAILURE_REASON, 'cli-unavailable', now())
  }

  const captureSwitchQuota =
    options.captureSwitchQuota === true &&
    result.code === 0 &&
    result.signal === null &&
    !result.timedOut &&
    !result.outputTruncated &&
    !options.signal?.aborted
  const reading = parseAntigravityUsageStdout(result.stdout, captureSwitchQuota)
  // Why the successful read is checked first: a real reading can never be evidence of a prompt, so
  // ordering it ahead of the turn check makes a false latch impossible.
  if ((!reading || reading.buckets.length === 0) && stdoutShowsModelTurn(result.stdout)) {
    usageCommandUnsupported = true
    return unavailable(UNSUPPORTED_USAGE_COMMAND_REASON, 'usage-unavailable', now())
  }
  if (!reading && result.stderr.includes('Authentication required. Please visit the URL')) {
    waitingForManualSignIn = true
    return unavailable(SIGN_IN_HOLD_REASON, 'missing-credentials', now())
  }
  if (result.timedOut) {
    return failed(
      'Antigravity usage is not available. The Antigravity CLI did not answer in time.',
      'usage-unavailable',
      now()
    )
  }
  if (!reading) {
    const failure = classifyAntigravityUsageFailure(`${result.stdout}\n${result.stderr}`)
    if (failure?.signedOut) {
      return unavailable(SIGN_IN_REASON, failure.failureKind, now())
    }
    if (failure?.failureKind === 'no-subscription') {
      return unavailable(
        'Antigravity usage is not available. This account is signed in but not entitled to Antigravity quota.',
        failure.failureKind,
        now()
      )
    }
    if (failure) {
      return failed(
        FAILURE_REASONS[failure.failureKind] ??
          'Antigravity usage is not available. The CLI could not read this account’s quota.',
        failure.failureKind,
        now()
      )
    }
  }
  if (!reading) {
    // Why a non-zero exit is reported only here: `runProcess` treats the exit code as data, and a
    // signed-out read is classified above, so the code only adds detail once the payload is missing.
    const exitDetail = result.code === 0 || result.code === null ? '' : ` (exit ${result.code})`
    return failed(
      `Antigravity usage is not available. The Antigravity CLI did not report a quota${exitDetail}.`,
      'parse',
      now()
    )
  }
  waitingForManualSignIn = false
  if (reading.buckets.length === 0) {
    return unavailable(
      'Antigravity usage is not available. agy reported no quota for this account.',
      'usage-unavailable',
      now()
    )
  }

  const limits: ProviderRateLimits = {
    provider: 'antigravity',
    session: reading.session,
    weekly: reading.weekly,
    buckets: reading.buckets.map(({ id: _id, ...bucket }) => bucket),
    updatedAt: now(),
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      lastSuccessfulSource: 'cli',
      credentialSource: 'antigravity-cli'
    }
  }
  if (reading.switchQuota && !stdoutShowsModelTurn(result.stdout)) {
    recordAntigravitySwitchQuota(limits, reading.switchQuota)
  }
  return limits
}
