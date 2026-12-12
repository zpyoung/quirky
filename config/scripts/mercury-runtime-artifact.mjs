#!/usr/bin/env node
/**
 * Quirky-side gate for the managed Mercury runtime artifact.
 *
 * Validates the fork's unsigned build output, packages the signed binary into a deterministic
 * archive with a detached manifest, verifies that bundle (digests, notices, pin, Developer ID
 * signature, team, notarization) and plans immutable release staging. Every refusal exits non-zero
 * with a stable `mercury-runtime: <code>:` prefix so CI can assert why it failed closed.
 *
 * Node built-ins only: this runs in the job that holds signing material. The CLI is
 * mercury-runtime-release.mjs; macOS signature checks live in mercury-runtime-signature.mjs.
 */
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ArchiveError, readArchive, writeArchive } from './mercury-runtime-archive.mjs'

export const DEFAULT_PIN_PATH = 'config/mercury-runtime/release-pin.json'
export const BUILD_RECORD = 'mercury-build.json'
export const MANIFEST = 'mercury-manifest.json'
export const NOTARIZATION_LOG = 'notarization-log.json'
export const TRUSTED_REPOSITORY = 'zpyoung/quirky'
export const TRUSTED_REFS = Object.freeze(['refs/heads/main', 'refs/heads/avatar-bots-mercury'])
export const TARGET = 'aarch64-apple-darwin'
export const POLICY_CONTRACT = 'execution-policy-v1'
export const POLICY_VERSION = 1

const SHA = /^[0-9a-f]{40}$/
const SHA256 = /^[0-9a-f]{64}$/
const REPOSITORY = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/
const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/
const TEAM = /^[A-Z0-9]{10}$/
const MAX_FILE_BYTES = 512 * 1024 * 1024
const MH_MAGIC_64 = 0xfeedfacf
const CPU_TYPE_ARM64 = 0x0100000c

export class MercuryRuntimeError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

export function fail(code, message) {
  throw new MercuryRuntimeError(code, message)
}

export function check(condition, code, message) {
  if (!condition) {
    fail(code, message)
  }
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

export function parseJson(text, what) {
  try {
    return JSON.parse(text)
  } catch {
    fail('malformed-json', `${what} is not valid JSON`)
  }
}

/** Parses and validates the reviewed pin; it is the only source of what may be built and signed. */
export function parsePin(text) {
  const pin = parseJson(text, 'release pin')
  check(isObject(pin) && pin.schemaVersion === 1, 'pin-invalid', 'pin schemaVersion must be 1')
  check(isObject(pin.fork), 'pin-invalid', 'pin.fork must be an object')
  check(
    REPOSITORY.test(pin.fork.repository ?? ''),
    'pin-invalid',
    'pin.fork.repository must be owner/name'
  )
  check(
    SHA.test(pin.fork.sha ?? ''),
    'pin-mutable-ref',
    'pin.fork.sha must be a full 40-hex commit'
  )
  check(
    Array.isArray(pin.fork.reviewedBranches) &&
      pin.fork.reviewedBranches.length > 0 &&
      pin.fork.reviewedBranches.every((branch) => /^[A-Za-z0-9._/-]+$/.test(branch)),
    'pin-invalid',
    'pin.fork.reviewedBranches must list protected branch names'
  )
  check(
    typeof pin.entrypoint === 'string' &&
      /^[A-Za-z0-9_][A-Za-z0-9._/-]*\.sh$/.test(pin.entrypoint) &&
      !pin.entrypoint.split('/').includes('..'),
    'pin-invalid',
    'pin.entrypoint must be a relative shell script path'
  )
  check(FILE_NAME.test(pin.binary ?? ''), 'pin-invalid', 'pin.binary must be a plain file name')
  check(/^[A-Za-z0-9.-]+$/.test(pin.identifier ?? ''), 'pin-invalid', 'pin.identifier is invalid')
  check(TEAM.test(pin.teamId ?? ''), 'pin-invalid', 'pin.teamId must be a 10-character team ID')
  check(
    Array.isArray(pin.requiredFiles) &&
      pin.requiredFiles.length > 0 &&
      pin.requiredFiles.every((name) => FILE_NAME.test(name) && name !== pin.binary),
    'pin-invalid',
    'pin.requiredFiles must list notice and source file names'
  )
  if (pin.rollback !== null) {
    validateRollback(pin.rollback)
  }
  return pin
}

function validateRollback(rollback) {
  check(
    isObject(rollback) &&
      VERSION.test(rollback.version ?? '') &&
      isNonEmptyString(rollback.tag) &&
      SHA256.test(rollback.manifestSha256 ?? '') &&
      SHA256.test(rollback.archiveSha256 ?? ''),
    'pin-invalid',
    'pin.rollback must be null or {version, tag, manifestSha256, archiveSha256}'
  )
}

export function readPin(path = DEFAULT_PIN_PATH) {
  return parsePin(readFileSync(path, 'utf8'))
}

/**
 * Refuses unless this is a manual dispatch of the trusted repository from a protected ref, running
 * the workflow file from the same commit it checked out.
 */
export function assertTrustedRun(env) {
  check(
    env.GITHUB_EVENT_NAME === 'workflow_dispatch',
    'untrusted-run',
    'only workflow_dispatch may sign'
  )
  check(env.GITHUB_REPOSITORY === TRUSTED_REPOSITORY, 'untrusted-run', 'repository is not trusted')
  check(
    TRUSTED_REFS.includes(env.GITHUB_REF),
    'untrusted-run',
    `ref ${env.GITHUB_REF} is not trusted`
  )
  check(
    SHA.test(env.GITHUB_SHA ?? '') && env.GITHUB_SHA === env.GITHUB_WORKFLOW_SHA,
    'untrusted-run',
    'workflow file must come from the checked-out commit'
  )
}

/** Returns a reason string when the bytes are not a thin arm64 Mach-O executable, else null. */
export function machOProblem(data) {
  if (data.length < 32) {
    return 'too short for a Mach-O header'
  }
  if (data.readUInt32LE(0) !== MH_MAGIC_64) {
    return 'not a thin 64-bit Mach-O'
  }
  if (data.readUInt32LE(4) !== CPU_TYPE_ARM64) {
    return 'not arm64'
  }
  if (data.readUInt32LE(12) !== 2) {
    return 'not an executable'
  }
  return null
}

function validateFileRecords(records, what) {
  check(Array.isArray(records), 'build-record-invalid', `${what} must be an array`)
  const seen = new Set()
  for (const record of records) {
    check(
      isObject(record) &&
        FILE_NAME.test(record.name ?? '') &&
        SHA256.test(record.sha256 ?? '') &&
        Number.isSafeInteger(record.size) &&
        record.size >= 0,
      'build-record-invalid',
      `${what} entries must be {name, sha256, size}`
    )
    check(!seen.has(record.name), 'build-record-invalid', `${what} lists ${record.name} twice`)
    seen.add(record.name)
  }
}

/** Validates the fork's build record shape; eligibility is checked separately and last. */
export function validateBuildRecord(build, pin) {
  check(
    isObject(build) && build.schemaVersion === 1,
    'build-record-invalid',
    'build schemaVersion must be 1'
  )
  for (const key of ['name', 'version', 'profile', 'minimumQuirkyBuild']) {
    check(isNonEmptyString(build[key]), 'build-record-invalid', `build.${key} is required`)
  }
  check(VERSION.test(build.version), 'build-record-invalid', 'build.version must be semver')
  check(
    /^[0-9]{4}\.[0-9]{4}\.[0-9]+$/.test(build.minimumQuirkyBuild),
    'build-record-invalid',
    'build.minimumQuirkyBuild must be a Quirky date version'
  )
  for (const key of ['upstream', 'fork']) {
    check(
      isObject(build[key]) &&
        REPOSITORY.test(build[key].repository ?? '') &&
        SHA.test(build[key].sha ?? ''),
      'build-record-invalid',
      `build.${key} must be {repository, sha}`
    )
  }
  check(
    build.fork.repository === pin.fork.repository && build.fork.sha === pin.fork.sha,
    'pin-mismatch',
    `build is from ${build.fork.repository}@${build.fork.sha}, pin requires ${pin.fork.repository}@${pin.fork.sha}`
  )
  check(build.target === TARGET, 'pin-mismatch', `build.target must be ${TARGET}`)
  check(
    isObject(build.rust) && isNonEmptyString(build.rust.rustc),
    'build-record-invalid',
    'build.rust.rustc is required'
  )
  for (const key of ['features', 'nativeLibraries', 'unsupportedCapabilities']) {
    check(
      Array.isArray(build[key]) && build[key].every(isNonEmptyString),
      'build-record-invalid',
      `build.${key} must be an array of strings`
    )
  }
  check(
    isObject(build.wireContract) &&
      isNonEmptyString(build.wireContract.name) &&
      isNonEmptyString(build.wireContract.version),
    'build-record-invalid',
    'build.wireContract must be {name, version}'
  )
  check(
    isObject(build.profileSchema) &&
      Number.isSafeInteger(build.profileSchema.min) &&
      Number.isSafeInteger(build.profileSchema.max) &&
      build.profileSchema.min >= 1 &&
      build.profileSchema.min <= build.profileSchema.max,
    'build-record-invalid',
    'build.profileSchema must be {min, max} with 1 <= min <= max'
  )
  check(
    isObject(build.runtimeAuthorization) &&
      build.runtimeAuthorization.contract === POLICY_CONTRACT &&
      Array.isArray(build.runtimeAuthorization.supportedVersions) &&
      build.runtimeAuthorization.supportedVersions.every(Number.isSafeInteger),
    'build-record-invalid',
    `build.runtimeAuthorization must name ${POLICY_CONTRACT}`
  )
  check(
    isObject(build.binary) &&
      build.binary.name === pin.binary &&
      SHA256.test(build.binary.sha256 ?? '') &&
      Number.isSafeInteger(build.binary.size),
    'build-record-invalid',
    `build.binary must be {name: ${pin.binary}, sha256, size}`
  )
  validateFileRecords(build.files, 'build.files')
}

/** Throws not-eligible unless the build advertises the required execution policy. */
export function assertEligible(build) {
  const authorization = build.runtimeAuthorization
  check(
    build.eligibleForSigning === true &&
      authorization.required === true &&
      authorization.supportedVersions.includes(POLICY_VERSION),
    'not-eligible',
    `build does not require ${POLICY_CONTRACT} v${POLICY_VERSION} or is not marked eligibleForSigning`
  )
}

function checkFileSet(files, pin, build, digests) {
  const expected = new Set([pin.binary, BUILD_RECORD, ...build.files.map((record) => record.name)])
  check(
    !build.files.some((record) => record.name === pin.binary || record.name === BUILD_RECORD),
    'build-record-invalid',
    'build.files must list only notice and source files'
  )
  for (const name of pin.requiredFiles) {
    check(
      files.has(name) && expected.has(name),
      'missing-notice',
      `required file ${name} is missing`
    )
  }
  for (const name of files.keys()) {
    check(expected.has(name), 'unexpected-file', `unexpected file ${name}`)
  }
  for (const name of expected) {
    check(files.has(name), 'missing-file', `listed file ${name} is missing`)
  }
  for (const record of build.files) {
    const data = files.get(record.name)
    check(
      data.length === record.size && digests(record.name) === record.sha256,
      'digest-mismatch',
      `${record.name} does not match its recorded digest`
    )
  }
}

/**
 * Reads and validates the fork's flat unsigned output directory. Returns the build record and the
 * file contents keyed by name.
 */
export function validateUnsigned(dir, pin) {
  const files = new Map()
  for (const entry of readdirSync(dir)) {
    const stat = lstatSync(join(dir, entry))
    check(stat.isFile(), 'not-regular-file', `${entry} is not a regular file`)
    check(FILE_NAME.test(entry), 'unexpected-file', `${entry} has an unsafe name`)
    check(stat.size <= MAX_FILE_BYTES, 'file-too-large', `${entry} is too large`)
    files.set(entry, readFileSync(join(dir, entry)))
  }
  check(files.has(BUILD_RECORD), 'missing-file', `${BUILD_RECORD} is missing`)
  const build = parseJson(files.get(BUILD_RECORD).toString('utf8'), BUILD_RECORD)
  validateBuildRecord(build, pin)
  checkFileSet(files, pin, build, (name) => sha256(files.get(name)))
  const binary = files.get(pin.binary)
  check(binary !== undefined, 'missing-file', `${pin.binary} is missing`)
  const problem = machOProblem(binary)
  check(problem === null, 'binary-not-arm64', `${pin.binary} is ${problem}`)
  check(
    binary.length === build.binary.size && sha256(binary) === build.binary.sha256,
    'digest-mismatch',
    `${pin.binary} does not match its recorded digest`
  )
  assertEligible(build)
  return { build, files }
}

export function archiveName(build) {
  return `mercury-gateway-${build.version}-darwin-arm64.tar.gz`
}

export function releaseTag(manifest) {
  return `mercury-runtime-v${manifest.version}-${manifest.fork.sha.slice(0, 12)}`
}

/**
 * Builds the signed archive and its detached manifest. The archive holds the signed binary, the
 * fork's build record and every notice/source file; the manifest pins the archive, the signed and
 * unsigned binary digests, the reviewed pin and the workflow provenance.
 */
export function packageSigned({ unsigned, signedBinary, notarization, pin, provenance }) {
  const { build, files } = unsigned
  check(
    machOProblem(signedBinary) === null,
    'binary-not-arm64',
    'signed binary is not a thin arm64 executable'
  )
  check(
    isObject(notarization) &&
      notarization.status === 'Accepted' &&
      isNonEmptyString(notarization.submissionId),
    'not-notarized',
    'notarization was not accepted'
  )
  const members = new Map()
  for (const [name, data] of files) {
    members.set(name, {
      data: name === pin.binary ? signedBinary : data,
      executable: name === pin.binary
    })
  }
  const archive = writeArchive(members)
  const manifest = {
    schemaVersion: 1,
    kind: 'quirky-mercury-runtime',
    name: build.name,
    version: build.version,
    target: build.target,
    upstream: build.upstream,
    fork: build.fork,
    rust: build.rust,
    profile: build.profile,
    features: build.features,
    unsupportedCapabilities: build.unsupportedCapabilities,
    runtimeAuthorization: build.runtimeAuthorization,
    wireContract: build.wireContract,
    minimumQuirkyBuild: build.minimumQuirkyBuild,
    profileSchema: build.profileSchema,
    nativeLibraries: build.nativeLibraries,
    archive: { name: archiveName(build), sha256: sha256(archive), size: archive.length },
    binary: {
      path: pin.binary,
      sha256: sha256(signedBinary),
      size: signedBinary.length,
      unsignedSha256: build.binary.sha256,
      identifier: pin.identifier,
      teamId: pin.teamId,
      hardenedRuntime: true,
      notarization: { submissionId: notarization.submissionId, status: notarization.status }
    },
    files: [...members.keys()].sort().map((name) => ({
      path: name,
      sha256: sha256(members.get(name).data),
      size: members.get(name).data.length
    })),
    buildRecordSha256: sha256(files.get(BUILD_RECORD)),
    rollback: pin.rollback,
    provenance
  }
  return { archive, manifest }
}

function readArchiveChecked(data) {
  try {
    return readArchive(data)
  } catch (error) {
    if (error instanceof ArchiveError) {
      fail(error.code, error.message)
    }
    throw error
  }
}

/**
 * Checks a signed bundle directory without macOS tools: manifest shape, pin agreement, archive and
 * member digests, notices, rollback and the embedded build record. Returns the manifest and archive
 * members.
 */
export function checkSigned(dir, pin) {
  const manifest = parseJson(readFileSync(join(dir, MANIFEST), 'utf8'), MANIFEST)
  check(
    isObject(manifest) &&
      manifest.schemaVersion === 1 &&
      manifest.kind === 'quirky-mercury-runtime',
    'manifest-invalid',
    'manifest schema is not quirky-mercury-runtime v1'
  )
  check(
    isObject(manifest.archive) && FILE_NAME.test(manifest.archive.name ?? ''),
    'manifest-invalid',
    'manifest.archive is invalid'
  )
  const archivePath = join(dir, manifest.archive.name)
  const stat = lstatSync(archivePath, { throwIfNoEntry: false })
  check(stat?.isFile() === true, 'missing-file', `${manifest.archive.name} is missing`)
  const archive = readFileSync(archivePath)
  check(
    archive.length === manifest.archive.size && sha256(archive) === manifest.archive.sha256,
    'digest-mismatch',
    'archive does not match the manifest'
  )
  const members = readArchiveChecked(archive)
  const recorded = new Map(
    (Array.isArray(manifest.files) ? manifest.files : []).map((file) => [file.path, file])
  )
  check(
    recorded.size === members.size,
    'manifest-drift',
    'manifest files do not match the archive members'
  )
  for (const [path, member] of members) {
    const record = recorded.get(path)
    check(record !== undefined, 'unexpected-file', `archive member ${path} is not in the manifest`)
    check(
      record.size === member.data.length && record.sha256 === sha256(member.data),
      'digest-mismatch',
      `${path} does not match the manifest`
    )
  }
  const recordData = members.get(BUILD_RECORD)
  check(recordData !== undefined, 'missing-file', `${BUILD_RECORD} is missing from the archive`)
  check(
    sha256(recordData.data) === manifest.buildRecordSha256,
    'digest-mismatch',
    'build record does not match the manifest'
  )
  const build = parseJson(recordData.data.toString('utf8'), BUILD_RECORD)
  validateBuildRecord(build, pin)
  assertEligible(build)
  const plain = new Map([...members].map(([path, member]) => [path, member.data]))
  checkFileSet(plain, pin, build, (name) => sha256(plain.get(name)))
  for (const key of ['name', 'version', 'target', 'profile', 'minimumQuirkyBuild']) {
    check(
      manifest[key] === build[key],
      'manifest-drift',
      `manifest.${key} differs from the build record`
    )
  }
  for (const key of [
    'upstream',
    'fork',
    'runtimeAuthorization',
    'wireContract',
    'profileSchema',
    'features',
    'unsupportedCapabilities',
    'nativeLibraries',
    'rust'
  ]) {
    check(
      JSON.stringify(manifest[key]) === JSON.stringify(build[key]),
      'manifest-drift',
      `manifest.${key} differs from the build record`
    )
  }
  const binary = members.get(pin.binary)
  const meta = manifest.binary
  check(binary?.executable === true, 'missing-file', `${pin.binary} is missing or not executable`)
  check(
    machOProblem(binary.data) === null,
    'binary-not-arm64',
    `${pin.binary} is not a thin arm64 executable`
  )
  check(
    isObject(meta) &&
      meta.path === pin.binary &&
      meta.sha256 === sha256(binary.data) &&
      meta.size === binary.data.length &&
      meta.unsignedSha256 === build.binary.sha256,
    'digest-mismatch',
    'manifest binary digests do not chain to the signed and unsigned binaries'
  )
  check(
    meta.identifier === pin.identifier &&
      meta.teamId === pin.teamId &&
      meta.hardenedRuntime === true,
    'pin-mismatch',
    'manifest signing identity differs from the pin'
  )
  check(
    meta.notarization?.status === 'Accepted' && isNonEmptyString(meta.notarization.submissionId),
    'not-notarized',
    'manifest does not record an accepted notarization'
  )
  check(
    JSON.stringify(manifest.rollback) === JSON.stringify(pin.rollback),
    'rollback-mismatch',
    'manifest rollback differs from the pin'
  )
  check(
    isObject(manifest.provenance) &&
      manifest.provenance.repository === TRUSTED_REPOSITORY &&
      SHA.test(manifest.provenance.sha ?? ''),
    'manifest-invalid',
    'manifest provenance must name the trusted Quirky commit'
  )
  return { manifest, members }
}

function assetDigests(release) {
  return new Map((release?.assets ?? []).map((asset) => [asset.name, asset.digest]))
}

/**
 * Decides how to stage a verified bundle given the repository's releases (GitHub REST shape, drafts
 * included). Returns `{ tag, state: 'new' | 'identical', assets }`; a tag whose assets differ is a
 * conflict, because staged artifacts are immutable. A pinned rollback target must still be retained.
 */
export function planStage(dir, pin, releases) {
  const { manifest } = checkSigned(dir, pin)
  const tag = releaseTag(manifest)
  const assets = new Map([
    [manifest.archive.name, `sha256:${manifest.archive.sha256}`],
    [MANIFEST, `sha256:${sha256(readFileSync(join(dir, MANIFEST)))}`],
    [NOTARIZATION_LOG, `sha256:${sha256(readFileSync(join(dir, NOTARIZATION_LOG)))}`]
  ])
  if (pin.rollback) {
    const target = releases.find((release) => release.tag_name === pin.rollback.tag)
    const digests = assetDigests(target)
    check(
      target !== undefined && !target.draft,
      'rollback-missing',
      `rollback release ${pin.rollback.tag} is not retained`
    )
    check(
      digests.get(MANIFEST) === `sha256:${pin.rollback.manifestSha256}` &&
        [...digests.values()].includes(`sha256:${pin.rollback.archiveSha256}`),
      'rollback-missing',
      `rollback release ${pin.rollback.tag} no longer holds the pinned digests`
    )
  }
  const existing = releases.filter((release) => release.tag_name === tag)
  check(existing.length <= 1, 'release-conflict', `more than one release uses ${tag}`)
  if (existing.length === 0) {
    return { tag, state: 'new', assets }
  }
  const digests = assetDigests(existing[0])
  check(
    digests.size === assets.size &&
      [...assets].every(([name, digest]) => digests.get(name) === digest),
    'release-conflict',
    `${tag} already holds different assets; staged artifacts are immutable`
  )
  return { tag, state: 'identical', assets }
}
