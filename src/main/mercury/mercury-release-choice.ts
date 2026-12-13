// Which installed Mercury release a profile's owner starts from: the pinned release when it is
// installed and compatible, else the release that profile's store last ran, for rollback.

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mercuryIncompatibilityText } from '../../shared/mercury-runtime'
import { readMercuryStoreState } from './mercury-profile-store'
import { MercuryRuntimeUnavailableError } from './mercury-owner-lease'
import {
  MercuryManifestSchema,
  mercuryIncompatibility,
  type MercuryHost,
  type MercuryManifest
} from './mercury-runtime-release'

const SEMVER = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/

export type MercuryInstalledRelease = { folder: string; version: string; current: boolean }

export type MercuryLaunchRelease = { folder: string; version: string; manifest: MercuryManifest }

export type MercuryReleaseSource = {
  /** This host's folder for Mercury profiles and the manifests of releases it activated. */
  mercuryRoot: string
  host: MercuryHost
  /** The signed manifest this build pins, or null without one. */
  pinnedManifest: () => MercuryManifest | null
  /** The release folder launches resolve to, as Quirky's installation reads it. */
  installedRelease: () => MercuryInstalledRelease | null
  releaseFolder: (version: string) => string
}

/** The release to start for the store at `storeRoot`, skipping `failed` versions. */
export async function chooseMercuryRelease(
  source: MercuryReleaseSource,
  storeRoot: string,
  failed: ReadonlySet<string>
): Promise<MercuryLaunchRelease> {
  const pinned = source.pinnedManifest()
  const incompatibility = mercuryIncompatibility(
    pinned ? { tag: 'pinned', manifest: pinned } : null,
    source.host
  )
  const installed = source.installedRelease()
  const state = await readMercuryStoreState(storeRoot)
  const candidates: string[] = []
  if (installed && incompatibility === null) {
    candidates.push(installed.version)
  }
  if (state && !candidates.includes(state.runtimeVersion)) {
    candidates.push(state.runtimeVersion)
  }
  for (const version of candidates) {
    if (failed.has(version)) {
      continue
    }
    const manifest =
      version === pinned?.version ? pinned : await storedManifest(source.mercuryRoot, version)
    const folder = source.releaseFolder(version)
    if (
      manifest &&
      mercuryIncompatibility({ tag: 'stored', manifest }, source.host) === null &&
      (await stat(folder).catch(() => null))?.isDirectory()
    ) {
      return { folder, version, manifest }
    }
  }
  if (incompatibility) {
    throw new MercuryRuntimeUnavailableError(
      incompatibility,
      mercuryIncompatibilityText(incompatibility)
    )
  }
  throw new MercuryRuntimeUnavailableError(
    installed ? 'start-failed' : 'not-installed',
    installed
      ? 'No verified Mercury release can start on this host. Repair it in Settings.'
      : 'Mercury is not installed on this host.'
  )
}

/** Keeps an activated release's signed manifest so a later build can roll back onto it. */
export async function rememberMercuryManifest(
  mercuryRoot: string,
  manifest: MercuryManifest
): Promise<void> {
  const dir = join(mercuryRoot, 'manifests')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temporary = join(dir, `.${randomUUID()}`)
  await writeFile(temporary, JSON.stringify(manifest), { mode: 0o600 })
  await rename(temporary, join(dir, `${manifest.version}.json`))
}

async function storedManifest(
  mercuryRoot: string,
  version: string
): Promise<MercuryManifest | null> {
  if (!SEMVER.test(version)) {
    return null
  }
  const text = await readFile(join(mercuryRoot, 'manifests', `${version}.json`), 'utf8').catch(
    () => null
  )
  const parsed = text === null ? null : MercuryManifestSchema.safeParse(parseJson(text))
  return parsed?.success && parsed.data.version === version ? parsed.data : null
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
