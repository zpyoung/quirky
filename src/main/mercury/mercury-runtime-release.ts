// The signed Mercury release this Quirky build trusts, and whether it can run on this host. The
// release is a reviewed source constant, never a mutable "latest" lookup: its signed manifest
// (produced by .github/workflows/mercury-runtime-release.yml) pins every byte Quirky installs.

import { z } from 'zod'
import {
  MERCURY_EXECUTION_POLICY_CONTRACT,
  MERCURY_EXECUTION_POLICY_VERSION,
  MERCURY_REFUSED_CAPABILITIES,
  type MercuryIncompatibility
} from '../../shared/mercury-runtime'
import type { ManagedRuntimePin } from '../node-runtime/managed-runtime-release'

const SHA256 = /^[0-9a-f]{64}$/
const SHA1 = /^[0-9a-f]{40}$/
const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/
const SEMVER = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/
const DATE_VERSION = /^[0-9]{4}\.[0-9]{4}\.[0-9]+$/
const RELEASE_TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export const MERCURY_FORK_REPOSITORY = 'zpyoung/mercury-hermes-rust-rewrite'
export const MERCURY_TARGET = 'aarch64-apple-darwin'
export const MERCURY_WIRE_CONTRACT = 'hermes-gateway-v1'
/** The profile store layout Quirky seeds and reads; a release must be able to open it. */
export const QUIRKY_MERCURY_PROFILE_SCHEMA = 1

const fileRecord = z.strictObject({
  path: z.string().regex(FILE_NAME),
  sha256: z.string().regex(SHA256),
  size: z.number().int().positive()
})

/** The fields of a signed `mercury-manifest.json` (quirky-mercury-runtime v1) Quirky relies on. */
export const MercuryManifestSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('quirky-mercury-runtime'),
  version: z.string().regex(SEMVER),
  target: z.string(),
  fork: z.object({ repository: z.string(), sha: z.string().regex(SHA1) }),
  wireContract: z.object({ name: z.string(), version: z.string() }),
  runtimeAuthorization: z.object({
    contract: z.string(),
    required: z.boolean().optional(),
    supportedVersions: z.array(z.number().int())
  }),
  features: z.array(z.string().min(1)).optional(),
  unsupportedCapabilities: z.array(z.string().min(1)),
  minimumQuirkyBuild: z.string().regex(DATE_VERSION),
  profileSchema: z
    .object({ min: z.number().int().min(1), max: z.number().int().min(1) })
    .refine(({ min, max }) => min <= max),
  archive: z.object({
    name: z.string().regex(FILE_NAME),
    sha256: z.string().regex(SHA256),
    size: z.number().int().positive()
  }),
  binary: z.object({
    path: z.string().regex(FILE_NAME),
    sha256: z.string().regex(SHA256),
    size: z.number().int().positive(),
    identifier: z.string().min(1),
    teamId: z.string().regex(/^[A-Z0-9]{10}$/),
    hardenedRuntime: z.literal(true)
  }),
  files: z.array(fileRecord).min(1)
})

export type MercuryManifest = z.infer<typeof MercuryManifestSchema>

/** A signed release kept as fork release assets: its tag and its detached manifest. */
export type MercuryQualifiedRelease = { tag: string; manifest: MercuryManifest }

export type MercuryHost = { platform: NodeJS.Platform; arch: string; quirkyVersion: string }

const VERSION_ORDER = new Intl.Collator(undefined, { numeric: true })

/** Why `release` cannot run on `host`, or null when it can. Fails closed on anything unproven. */
export function mercuryIncompatibility(
  release: MercuryQualifiedRelease | null,
  host: MercuryHost
): MercuryIncompatibility | null {
  if (!release) {
    return 'not-pinned'
  }
  const { manifest } = release
  if (host.platform !== 'darwin' || host.arch !== 'arm64' || manifest.target !== MERCURY_TARGET) {
    return 'unsupported-platform'
  }
  if (
    !DATE_VERSION.test(host.quirkyVersion) ||
    VERSION_ORDER.compare(host.quirkyVersion, manifest.minimumQuirkyBuild) < 0
  ) {
    return 'quirky-too-old'
  }
  if (manifest.wireContract.name !== MERCURY_WIRE_CONTRACT) {
    return 'wire-contract'
  }
  const authorization = manifest.runtimeAuthorization
  if (
    authorization.contract !== MERCURY_EXECUTION_POLICY_CONTRACT ||
    authorization.required !== true ||
    !authorization.supportedVersions.includes(MERCURY_EXECUTION_POLICY_VERSION)
  ) {
    return 'execution-policy'
  }
  if (missingMercuryRefusals(manifest.unsupportedCapabilities).length > 0) {
    return 'refused-capabilities'
  }
  if (!profileSchemaOpens(manifest.profileSchema, QUIRKY_MERCURY_PROFILE_SCHEMA)) {
    return 'profile-schema'
  }
  return null
}

/** The capabilities Quirky needs refused that a build's `unsupportedCapabilities` leaves on.
 *  Extra refusals only narrow the build, so they don't count against it. */
export function missingMercuryRefusals(refused: readonly string[]): string[] {
  return MERCURY_REFUSED_CAPABILITIES.filter((capability) => !refused.includes(capability))
}

/** Whether a release declaring `range` can open a store last written at `storeSchema`. */
export function profileSchemaOpens(
  range: MercuryManifest['profileSchema'],
  storeSchema: number | null
): boolean {
  return storeSchema === null || (range.min <= storeSchema && storeSchema <= range.max)
}

/** The parsed release, or the reason it is unusable. A malformed constant is never trusted. */
export function parseMercuryQualifiedRelease(value: unknown): MercuryQualifiedRelease | null {
  const parsed = z
    .strictObject({ tag: z.string().regex(RELEASE_TAG), manifest: MercuryManifestSchema })
    .safeParse(value)
  if (!parsed.success) {
    return null
  }
  const { manifest } = parsed.data
  const paths = manifest.files.map((file) => file.path)
  const binary = manifest.files.find((file) => file.path === manifest.binary.path)
  const coherent =
    manifest.fork.repository === MERCURY_FORK_REPOSITORY &&
    new Set(paths).size === paths.length &&
    binary?.sha256 === manifest.binary.sha256 &&
    binary.size === manifest.binary.size
  return coherent ? parsed.data : null
}

/** The immutable fork release asset; the manifest's digest, not the URL, is the authority. */
export function mercuryArchiveUrl(release: MercuryQualifiedRelease): string {
  const tag = encodeURIComponent(release.tag)
  const name = encodeURIComponent(release.manifest.archive.name)
  return `https://github.com/${MERCURY_FORK_REPOSITORY}/releases/download/${tag}/${name}`
}

export function mercuryRuntimePin(release: MercuryQualifiedRelease): ManagedRuntimePin {
  const { manifest } = release
  return {
    version: manifest.version,
    url: mercuryArchiveUrl(release),
    archiveSha256: manifest.archive.sha256,
    archiveBytes: manifest.archive.size,
    format: 'tar.gz',
    executables: [manifest.binary.path]
  }
}
