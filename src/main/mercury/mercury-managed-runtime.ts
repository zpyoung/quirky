// Mercury as a runtime Quirky installs when the person asks and supervises on the host that runs it.
// Installing is the opt-in: nothing downloads, and no owner starts, until then.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-environment'
import type { ManagedRuntimeInstallState } from '../../shared/managed-runtime-install'
import { mercuryIncompatibilityText } from '../../shared/mercury-runtime'
import {
  resolveInstalledRuntimeRelease,
  type ManagedRuntime
} from '../node-runtime/managed-runtime-release'
import { MERCURY_QUALIFIED_RELEASE } from './mercury-qualified-release'
import {
  mercuryIncompatibility,
  mercuryRuntimePin,
  type MercuryHost,
  type MercuryManifest,
  type MercuryQualifiedRelease
} from './mercury-runtime-release'
import {
  probeMercuryBuildInfo,
  verifyMercuryReleaseFiles,
  verifyMercurySignature,
  type MercurySignatureMode
} from './mercury-runtime-verification'
import { MercuryRuntimeManager, type MercuryRuntimeManagerDeps } from './mercury-runtime-manager'

export const MERCURY_RUNTIME_LABEL = 'Mercury'

export function mercuryRuntimeRoot(dataDirectory: string): string {
  return join(dataDirectory, 'agent-runtimes', 'mercury')
}

export function currentMercuryHost(): MercuryHost {
  return {
    platform: process.platform,
    arch: process.arch,
    quirkyVersion: getAppEnvironment().getVersion()
  }
}

/** Files, signature and the binary's own policy report; install also checks notarization. */
export async function verifyMercuryRelease(
  folder: string,
  manifest: MercuryManifest,
  mode: MercurySignatureMode,
  signal: AbortSignal
): Promise<void> {
  await verifyMercuryReleaseFiles(folder, manifest, signal)
  const binary = join(folder, manifest.binary.path)
  await verifyMercurySignature(binary, manifest, mode, signal)
  const scratch = await mkdtemp(join(tmpdir(), 'quirky-mercury-probe-'))
  try {
    await probeMercuryBuildInfo(binary, manifest, scratch, signal)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export type MercuryVerifier = typeof verifyMercuryRelease

/** The managed runtime for `release`; it offers no pin, so nothing installs, unless the release is
 *  signed-qualified and compatible with this host. */
export function createMercuryManagedRuntime(
  release: MercuryQualifiedRelease | null,
  host: MercuryHost,
  verify: MercuryVerifier = verifyMercuryRelease
): ManagedRuntime {
  const usable = mercuryIncompatibility(release, host) === null ? release : null
  const pin = usable ? mercuryRuntimePin(usable) : null
  return {
    label: MERCURY_RUNTIME_LABEL,
    root: mercuryRuntimeRoot,
    pin: () => pin,
    validate: async (folder, installing, signal) => {
      if (!usable || installing.archiveSha256 !== usable.manifest.archive.sha256) {
        throw new Error('Quirky installs only the signed Mercury release it pins.')
      }
      await verify(folder, usable.manifest, 'install', signal)
    }
  }
}

/** Why Mercury is unavailable here, for the install state; absent while it is available. */
export function mercuryUnavailableNote(
  release: MercuryQualifiedRelease | null,
  host: MercuryHost
): Pick<ManagedRuntimeInstallState, 'unavailableReason'> {
  const reason = mercuryIncompatibility(release, host)
  return reason ? { unavailableReason: mercuryIncompatibilityText(reason) } : {}
}

let manager: MercuryRuntimeManager | null = null
let profileHooks: Pick<MercuryRuntimeManagerDeps, 'providerRoute' | 'prepareProfile'> = {}

/** The host's profile service, which gives each owner launch its relay route and SOUL.md. An owner
 *  started with none bound has no route at all, so its model calls fail on loopback. */
export function bindMercuryProfileHooks(
  hooks: Pick<MercuryRuntimeManagerDeps, 'providerRoute' | 'prepareProfile'>
): void {
  profileHooks = hooks
}

/** The host's single Mercury supervisor, rooted in this Quirky profile's data folder. */
export function getMercuryRuntimeManager(dataDirectory: string): MercuryRuntimeManager {
  if (manager) {
    return manager
  }
  const runtime = createMercuryManagedRuntime(MERCURY_QUALIFIED_RELEASE, currentMercuryHost())
  const root = mercuryRuntimeRoot(dataDirectory)
  manager = new MercuryRuntimeManager({
    mercuryRoot: join(dataDirectory, 'mercury'),
    host: currentMercuryHost(),
    pinnedManifest: () => MERCURY_QUALIFIED_RELEASE?.manifest ?? null,
    installedRelease: () => resolveInstalledRuntimeRelease(root, runtime.pin()).release,
    releaseFolder: (version) => join(root, version),
    verifyLaunch: (folder, manifest, signal) =>
      verifyMercuryRelease(folder, manifest, 'launch', signal),
    providerRoute: async (ref) => {
      const route = profileHooks.providerRoute
      if (!route) {
        throw new Error('Mercury profiles are not ready on this host yet.')
      }
      return route(ref)
    },
    prepareProfile: async (ref, paths) => profileHooks.prepareProfile?.(ref, paths)
  })
  return manager
}

/** The supervisor if one was ever created; quit and removal need nothing started for them. */
export function existingMercuryRuntimeManager(): MercuryRuntimeManager | null {
  return manager
}

/** Whether the pinned release is installed here and could start owners. */
export function mercuryReleaseInstalled(dataDirectory: string): boolean {
  const runtime = createMercuryManagedRuntime(MERCURY_QUALIFIED_RELEASE, currentMercuryHost())
  const pin = runtime.pin()
  return (
    pin !== null &&
    resolveInstalledRuntimeRelease(mercuryRuntimeRoot(dataDirectory), pin).release !== null
  )
}
