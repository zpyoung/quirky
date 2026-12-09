import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { preflightProfileStateRuntime } from '../persistence/profile-state/profile-state-runtime-preflight'
import {
  QUIRKYD_STARTUP_PREFLIGHT_FLAG,
  QUIRKYD_PROFILE_PREFLIGHT_TIMEOUT_MS,
  parseQuirkydProfilePreflight,
  quirkydProfilePreflightResponseSchema,
  type QuirkydProfilePreflightResponse
} from '../../shared/quirkyd-profile-preflight'
import { readQuirkydArtifactIdentity } from './quirkyd-artifact-identity'
import { QUIRKYD_EXIT_CONFIGURATION } from './quirkyd-configuration-exit'
import {
  QUIRKYD_SERVER_ENTRY_FILENAME,
  QUIRKYD_VERSION_FILENAME
} from '../../shared/quirkyd-artifacts'
import { QUIRKYD_NODE_RUNTIME_IDENTITY } from '../../shared/quirkyd-node-runtime-identity'
import { isBunCompiledExecutable } from '../../shared/bun-compiled-executable'
import { runProcess } from '@quirky/process-host'
import { preflightQuirkydNativeRuntime } from './quirkyd-runtime-native-preflight'
import { quirkydCompileCacheEnv } from './quirkyd-compile-cache'
import {
  consumeQuirkydStartupQualification,
  discardQuirkydStartupQualification,
  isQualifiableQuirkydSlot,
  quirkydStartupQualificationKey,
  recordQuirkydStartupQualification
} from './quirkyd-startup-qualification'
import {
  isRunningAsBundledQuirkydRuntime,
  QuirkydBundledRuntimeError,
  resolveBundledQuirkydSlot
} from './quirkyd-bundled-runtime'

let pendingQualification: { directory: string; key: string } | null = null
// The last marker write; recording fails open, so it never rejects.
let markerRecording: Promise<void> = Promise.resolve()

/**
 * Check every packaged start before a profile index, data-root lock or import is touched.
 * Resolves true when a marker from an earlier launch on this unchanged host vouched for the slot,
 * so the node-pty probe may be skipped too.
 */
export async function preflightBundledQuirkydStartup(): Promise<boolean> {
  const directory = resolveBundledQuirkydSlot()
  if (!isRunningAsBundledQuirkydRuntime(directory)) {
    return false
  }
  const identity = await readInstalledVersion(directory)
  const key = isQualifiableQuirkydSlot(directory)
    ? await quirkydStartupQualificationKey(directory, identity).catch(() => null)
    : null
  if (key && (await consumeQuirkydStartupQualification(directory, key))) {
    pendingQualification = { directory, key }
    return true
  }
  try {
    await runStartupPreflightChild(directory, identity)
  } catch (error) {
    if (key) {
      await discardQuirkydStartupQualification(directory)
    }
    throw error
  }
  pendingQualification = key ? { directory, key } : null
  return false
}

/** node-pty failed to load at spawn: the next launch must re-probe and report why. */
export async function discardBundledQuirkydStartupQualification(): Promise<void> {
  pendingQualification = null
  // A record still renaming its marker into place would recreate it after an earlier unlink.
  await markerRecording
  const directory = resolveBundledQuirkydSlot()
  if (isQualifiableQuirkydSlot(directory)) {
    await discardQuirkydStartupQualification(directory)
  }
}

/** A launch whose node-pty probe did not pass must not let the next one skip either probe. */
export function forgetBundledQuirkydStartupQualification(): void {
  pendingQualification = null
}

/** Call once readiness is published: only a launch that got there lets the next one skip. */
export async function confirmBundledQuirkydStartupQualified(): Promise<void> {
  const qualified = pendingQualification
  pendingQualification = null
  if (qualified) {
    markerRecording = recordQuirkydStartupQualification(qualified.directory, qualified.key)
    await markerRecording
  }
}

async function runStartupPreflightChild(directory: string, identity: string): Promise<void> {
  const nonce = randomUUID()
  const bunVersion = isBunCompiledExecutable() ? process.versions.bun : undefined
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    QUIRKY_BACKGROUND_LAUNCH: '1',
    ...(bunVersion ? {} : quirkydCompileCacheEnv(directory))
  }
  if (bunVersion) {
    // This child runs the embedded server entry, not Bun in interpreter mode.
    delete env.BUN_BE_BUN
    delete env.NODE_COMPILE_CACHE
  }
  // Keep disposable SQLite ownership and native state out of the serving process.
  const result = await runProcess({
    program: process.execPath,
    args: bunVersion
      ? [QUIRKYD_STARTUP_PREFLIGHT_FLAG, nonce]
      : [join(directory, QUIRKYD_SERVER_ENTRY_FILENAME), QUIRKYD_STARTUP_PREFLIGHT_FLAG, nonce],
    env,
    timeoutMs: QUIRKYD_PROFILE_PREFLIGHT_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024,
    terminationBarrier: true
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    const Failure = result.code === QUIRKYD_EXIT_CONFIGURATION ? QuirkydBundledRuntimeError : Error
    throw new Failure(`The bundled Quirky runtime failed readiness: ${result.stderr}`)
  }
  try {
    parseQuirkydProfilePreflight(
      result.stdout,
      nonce,
      bunVersion ? { runtime: 'bun', runtimeVersion: bunVersion } : QUIRKYD_NODE_RUNTIME_IDENTITY,
      identity
    )
  } catch (cause) {
    throw new QuirkydBundledRuntimeError(
      'The bundled runtime returned invalid readiness identity',
      {
        cause
      }
    )
  }
}

/** Only disposable state is opened; no server, profile index or host adapters are installed. */
export async function runQuirkydProfilePreflight(
  nonce: string | undefined,
  options: { nativeFeatures?: boolean } = {}
): Promise<void> {
  const checkedNonce = z.string().uuid().parse(nonce)
  const directory = resolveBundledQuirkydSlot()
  let artifactVersion: string
  try {
    artifactVersion = await readQuirkydArtifactIdentity(directory)
  } catch (cause) {
    throw new QuirkydBundledRuntimeError('The bundled Quirky artifacts are incomplete or altered', {
      cause
    })
  }
  const result = await preflightProfileStateRuntime()
  // Why only inside the bundled runtime: a host Node rollback launcher never serves this slot.
  if (isRunningAsBundledQuirkydRuntime(directory)) {
    await preflightQuirkydNativeRuntime(options)
  }
  const bunVersion = isBunCompiledExecutable() ? process.versions.bun : undefined
  const response: QuirkydProfilePreflightResponse = {
    type: 'quirky_profile_state_ready',
    nonce: checkedNonce,
    runtime: bunVersion ? 'bun' : 'node',
    runtimeVersion: bunVersion ?? process.versions.node,
    artifactVersion,
    ...result
  }
  console.log(JSON.stringify(response))
}

async function readInstalledVersion(directory: string): Promise<string> {
  try {
    return quirkydProfilePreflightResponseSchema.shape.artifactVersion.parse(
      (await readFile(join(directory, QUIRKYD_VERSION_FILENAME), 'utf8')).trim()
    )
  } catch (cause) {
    throw new QuirkydBundledRuntimeError(
      'The installed Quirky artifact version is missing or invalid',
      {
        cause
      }
    )
  }
}
