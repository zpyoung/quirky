// Proves an unpacked Mercury release is the signed one its manifest names before Quirky publishes
// or launches it: exact file set and digests, Apple signature identity, and the execution policy
// and refused capabilities the binary itself reports.

import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { z } from 'zod'
import {
  MERCURY_EXECUTION_POLICY_CONTRACT,
  MERCURY_EXECUTION_POLICY_VERSION
} from '../../shared/mercury-runtime'
import { fileSha256 } from '../node-runtime/pinned-runtime-materializer'
import { RUNTIME_RELEASE_RECEIPT } from '../node-runtime/managed-runtime-release'
import { ManagedRuntimeValidationRefusal } from '../node-runtime/managed-runtime-release-install'
import type { MercuryManifest } from './mercury-runtime-release'

export type MercuryVerificationCode =
  | 'file-set'
  | 'digest-mismatch'
  | 'signature-invalid'
  | 'untrusted-signature'
  | 'team-mismatch'
  | 'identifier-mismatch'
  | 'hardened-runtime-missing'
  | 'entitlements-present'
  | 'not-notarized'
  | 'build-info'

export class MercuryVerificationError extends ManagedRuntimeValidationRefusal {
  constructor(
    readonly code: MercuryVerificationCode,
    message: string
  ) {
    super(message)
  }
}

const CODESIGN = '/usr/bin/codesign'
const PROBE_TIMEOUT_MS = 30_000
const PROBE_OUTPUT_BYTES = 64 * 1024
const DEVELOPER_ID =
  'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'

/** Every file the manifest lists, at its size and digest, and nothing else but Quirky's receipt. */
export async function verifyMercuryReleaseFiles(
  folder: string,
  manifest: MercuryManifest,
  signal: AbortSignal
): Promise<void> {
  const expected = new Set(manifest.files.map((file) => file.path))
  const present = (await readdir(folder)).filter((name) => name !== RUNTIME_RELEASE_RECEIPT)
  if (present.length !== expected.size || present.some((name) => !expected.has(name))) {
    throw new MercuryVerificationError(
      'file-set',
      'The Mercury release does not hold exactly the files its signed manifest lists.'
    )
  }
  for (const file of manifest.files) {
    const path = join(folder, file.path)
    const stat = await lstat(path)
    if (
      !stat.isFile() ||
      stat.size !== file.size ||
      (await fileSha256(path, signal)) !== file.sha256
    ) {
      signal.throwIfAborted()
      throw new MercuryVerificationError(
        'digest-mismatch',
        `Mercury's ${file.path} does not match its signed manifest.`
      )
    }
  }
}

export type MercurySignatureMode = 'install' | 'launch'

/** The pinned Developer ID team and identifier, hardened runtime and no entitlements. Install also
 *  asks Apple for the notarization ticket; a launch rechecks the local signature only. */
export async function verifyMercurySignature(
  binary: string,
  manifest: MercuryManifest,
  mode: MercurySignatureMode,
  signal: AbortSignal
): Promise<void> {
  const { identifier, teamId } = manifest.binary
  await requireCodesign(['--verify', '--strict', binary], 'signature-invalid', signal)
  await requireCodesign(
    [
      '--verify',
      '--strict',
      '-R',
      `=${DEVELOPER_ID} and certificate leaf[subject.OU] = ${JSON.stringify(teamId)}`,
      binary
    ],
    'untrusted-signature',
    signal
  )
  const details = await codesign(['-d', '--verbose=4', binary], signal)
  if (details.code !== 0) {
    throw new MercuryVerificationError('signature-invalid', 'codesign could not read Mercury.')
  }
  const field = (name: string): string | undefined =>
    details.output.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1]
  if (field('TeamIdentifier') !== teamId) {
    throw new MercuryVerificationError('team-mismatch', `Mercury is not signed by ${teamId}.`)
  }
  if (field('Identifier') !== identifier) {
    throw new MercuryVerificationError('identifier-mismatch', `Mercury is not ${identifier}.`)
  }
  const flags = details.output.match(/flags=0x[0-9a-f]+\(([^)]*)\)/)?.[1]?.split(',') ?? []
  if (!flags.includes('runtime')) {
    throw new MercuryVerificationError(
      'hardened-runtime-missing',
      'Mercury lacks the hardened runtime.'
    )
  }
  const entitlements = await codesign(['-d', '--entitlements', '-', '--xml', binary], signal)
  // a failed inspection is doubt, not an empty set
  if (entitlements.code !== 0 || /<key>/.test(entitlements.stdout)) {
    throw new MercuryVerificationError(
      'entitlements-present',
      'Mercury carries entitlements or they could not be read.'
    )
  }
  if (mode === 'install') {
    await requireCodesign(
      ['--verify', '--strict', '--check-notarization', '-R=notarized', binary],
      'not-notarized',
      signal
    )
  }
}

/** `--build-info` must report the execution policy and the refused capabilities the manifest
 *  declares, run with no inherited environment so no credential or Python lookup reaches it. */
export async function probeMercuryBuildInfo(
  binary: string,
  manifest: MercuryManifest,
  scratchHome: string,
  signal: AbortSignal
): Promise<void> {
  const result = await runProcess({
    program: binary,
    args: ['--build-info'],
    cwd: scratchHome,
    env: { HOME: scratchHome, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
    timeoutMs: PROBE_TIMEOUT_MS,
    maxOutputBytes: PROBE_OUTPUT_BYTES,
    signal
  })
  signal.throwIfAborted()
  const reported = result.code === 0 && !result.timedOut ? parseBuildInfo(result.stdout) : null
  const declared = manifest.runtimeAuthorization
  if (
    !reported ||
    !sameMembers(reported.unsupportedCapabilities, manifest.unsupportedCapabilities) ||
    reported.contract !== declared.contract ||
    reported.contract !== MERCURY_EXECUTION_POLICY_CONTRACT ||
    reported.required !== true ||
    !reported.supportedVersions.includes(MERCURY_EXECUTION_POLICY_VERSION) ||
    JSON.stringify([...reported.supportedVersions].sort()) !==
      JSON.stringify([...declared.supportedVersions].sort())
  ) {
    throw new MercuryVerificationError(
      'build-info',
      'Mercury does not report the execution policy and refusals its signed manifest declares.'
    )
  }
}

function sameMembers(left: readonly string[] | null, right: readonly string[]): boolean {
  return (
    left !== null &&
    left.length === right.length &&
    JSON.stringify([...left].sort()) === JSON.stringify([...right].sort())
  )
}

const BuildInfoSchema = z.object({
  authorization: z.object({
    contract: z.unknown(),
    required: z.unknown(),
    supported_versions: z.array(z.unknown()).catch([])
  }),
  unsupported_capabilities: z.array(z.string()).nullable().catch(null)
})

function parseBuildInfo(stdout: string): {
  contract: unknown
  required: unknown
  supportedVersions: number[]
  unsupportedCapabilities: string[] | null
} | null {
  let info: unknown
  try {
    info = JSON.parse(stdout)
  } catch {
    return null
  }
  const parsed = BuildInfoSchema.safeParse(info)
  if (!parsed.success) {
    return null
  }
  const { authorization, unsupported_capabilities } = parsed.data
  return {
    contract: authorization.contract,
    required: authorization.required,
    supportedVersions: authorization.supported_versions.filter((v): v is number =>
      Number.isInteger(v)
    ),
    unsupportedCapabilities: unsupported_capabilities
  }
}

async function codesign(
  args: string[],
  signal: AbortSignal
): Promise<{ code: number | null; stdout: string; output: string }> {
  const result = await runProcess({
    program: CODESIGN,
    args,
    timeoutMs: PROBE_TIMEOUT_MS,
    maxOutputBytes: PROBE_OUTPUT_BYTES,
    signal
  })
  signal.throwIfAborted()
  return {
    code: result.timedOut ? null : result.code,
    stdout: result.stdout,
    output: `${result.stdout}${result.stderr}`
  }
}

async function requireCodesign(
  args: string[],
  code: MercuryVerificationCode,
  signal: AbortSignal
): Promise<void> {
  if ((await codesign(args, signal)).code !== 0) {
    throw new MercuryVerificationError(
      code,
      `Mercury's signature failed the ${code} check, so it wasn't installed.`
    )
  }
}
