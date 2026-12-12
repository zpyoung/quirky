/**
 * macOS signature checks for the Mercury runtime gate: a valid, hardened, notarized Developer ID
 * Application signature from the pinned team and identifier, carrying only the pinned entitlements.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, checkSigned } from './mercury-runtime-artifact.mjs'

const DEVELOPER_ID =
  'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'

function codesign(args) {
  const result = spawnSync('/usr/bin/codesign', args, { encoding: 'utf8' })
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() }
}

function detailsOf(path) {
  const { output } = codesign(['-d', '--verbose=4', path])
  const field = (name) => output.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1]
  return {
    identifier: field('Identifier'),
    teamId: field('TeamIdentifier'),
    flags: output.match(/flags=0x[0-9a-f]+\(([^)]*)\)/)?.[1] ?? ''
  }
}

/** Returns the entitlement keys embedded in a signature. */
export function entitlementKeys(path) {
  const { stdout } = spawnSync('/usr/bin/codesign', ['-d', '--entitlements', '-', '--xml', path], {
    encoding: 'utf8'
  })
  return [...(stdout ?? '').matchAll(/<key>([^<]*)<\/key>/g)].map((match) => match[1])
}

/** Throws not-notarized unless Apple's notarization service has a ticket for this binary. */
export function assertNotarized(path) {
  const result = codesign(['--verify', '--strict', '--check-notarization', '-R=notarized', path])
  check(result.ok, 'not-notarized', `notarization check failed: ${result.output}`)
}

/** Verifies a Mach-O on disk is a hardened, notarized Developer ID signature from the pinned team. */
export function verifySignature(path, pin) {
  const valid = codesign(['--verify', '--strict', '--verbose=2', path])
  check(valid.ok, 'signature-invalid', `signature is invalid: ${valid.output}`)
  const developerId = codesign(['--verify', '--strict', '-R', `=${DEVELOPER_ID}`, path])
  check(
    developerId.ok,
    'untrusted-signature',
    'signature is not an Apple-issued Developer ID Application signature'
  )
  const team = codesign([
    '--verify',
    '--strict',
    '-R',
    `=${DEVELOPER_ID} and certificate leaf[subject.OU] = ${JSON.stringify(pin.teamId)}`,
    path
  ])
  check(team.ok, 'team-mismatch', `signature is not from team ${pin.teamId}`)
  const details = detailsOf(path)
  check(details.teamId === pin.teamId, 'team-mismatch', `TeamIdentifier is ${details.teamId}`)
  check(
    details.identifier === pin.identifier,
    'identifier-mismatch',
    `Identifier is ${details.identifier}, pin requires ${pin.identifier}`
  )
  check(
    details.flags.split(',').includes('runtime'),
    'hardened-runtime-missing',
    'signature lacks the hardened runtime'
  )
  const extra = entitlementKeys(path).filter((key) => !pin.entitlements.includes(key))
  check(
    extra.length === 0,
    'entitlements-present',
    `signature carries entitlements the pin does not allow: ${extra.join(', ')}`
  )
  assertNotarized(path)
}

/** Full verification of a signed bundle directory, including the binary's signature on macOS. */
export function verifySigned(dir, pin) {
  const { manifest, members } = checkSigned(dir, pin)
  const scratch = mkdtempSync(join(tmpdir(), 'mercury-verify-'))
  try {
    const path = join(scratch, pin.binary)
    writeFileSync(path, members.get(pin.binary).data, { mode: 0o755 })
    verifySignature(path, pin)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  return manifest
}
