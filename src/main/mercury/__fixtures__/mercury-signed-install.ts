// The signed lane's only way to a Mercury binary: install the release this build pins through the
// product installer, exactly as Settings does, and hand suites what that install proved.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { MERCURY_RUNTIME_CAPABILITIES } from '../../../shared/mercury-runtime'
import { installRuntimeRelease } from '../../node-runtime/managed-runtime-release-install'
import { resolveInstalledRuntimeRelease } from '../../node-runtime/managed-runtime-release'
import {
  createMercuryManagedRuntime,
  mercuryRuntimeRoot,
  verifyMercuryRelease
} from '../mercury-managed-runtime'
import { MERCURY_QUALIFIED_RELEASE } from '../mercury-qualified-release'
import {
  mercuryIncompatibility,
  mercuryRuntimePin,
  type MercuryHost,
  type MercuryManifest,
  type MercuryQualifiedRelease
} from '../mercury-runtime-release'
import type { MercuryReleaseSource } from '../mercury-release-choice'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))

export type SignedExpectations = {
  missingRefusals: string[]
  managerLifecycle: boolean
  runtimeCapabilities: string[]
  mcpSessionBinding: boolean
  spendBudgetMode: 'off' | 'hard' | null
}

/** What Quirky requires of any signed build, from its own constants rather than the build's. */
export const SIGNED_EXPECTATIONS: SignedExpectations = {
  missingRefusals: [],
  managerLifecycle: true,
  runtimeCapabilities: MERCURY_RUNTIME_CAPABILITIES.filter(
    (capability) =>
      capability !== 'quirky-native-providers-v1' ||
      MERCURY_QUALIFIED_RELEASE?.manifest.features?.includes(capability)
  ),
  mcpSessionBinding: true,
  spendBudgetMode: 'off'
}

export type SignedMercuryInstall = {
  tag: string
  folder: string
  binary: string
  manifest: MercuryManifest
  /** The release source getMercuryRuntimeManager builds, minus the singleton and verify hook. */
  source: Omit<MercuryReleaseSource, 'mercuryRoot'>
}

/** This checkout's host: the runner's platform and the build version package.json names. */
export function signedLaneHost(): MercuryHost {
  const { version } = z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')))
  return { platform: process.platform, arch: process.arch, quirkyVersion: version }
}

/** Installs MERCURY_QUALIFIED_RELEASE into `dataDirectory` and re-verifies it as a launch would.
 *  Throws, so a case fails rather than skips, when this build pins nothing or can't run it here. */
export async function installSignedMercury(
  dataDirectory: string,
  signal: AbortSignal,
  release: MercuryQualifiedRelease | null = MERCURY_QUALIFIED_RELEASE
): Promise<SignedMercuryInstall> {
  const host = signedLaneHost()
  const incompatibility = mercuryIncompatibility(release, host)
  if (!release || incompatibility) {
    throw new Error(
      `The signed lane needs a pinned signed Mercury release this host can run (${incompatibility}).`
    )
  }
  const runtime = createMercuryManagedRuntime(release, host)
  const root = mercuryRuntimeRoot(dataDirectory)
  const pin = mercuryRuntimePin(release)
  await installRuntimeRelease({
    agent: 'mercury-signed-lane',
    runtime,
    root,
    pin,
    fetcher: (url, init) => globalThis.fetch(url, init),
    signal,
    publish: () => {},
    commit: () => {}
  })
  const installed = resolveInstalledRuntimeRelease(root, pin).release
  if (!installed?.current) {
    throw new Error('The signed Mercury release did not install as the current release.')
  }
  const { manifest } = release
  await verifyMercuryRelease(installed.folder, manifest, 'launch', signal)
  return {
    tag: release.tag,
    folder: installed.folder,
    binary: join(installed.folder, manifest.binary.path),
    manifest,
    source: {
      host,
      pinnedManifest: () => manifest,
      installedRelease: () => resolveInstalledRuntimeRelease(root, runtime.pin()).release,
      releaseFolder: (version) => join(root, version)
    }
  }
}
