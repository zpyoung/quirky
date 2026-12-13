#!/usr/bin/env node
/**
 * macOS-only, secret-free rehearsal of the Mercury artifact gate. Validates the real unsigned fork
 * build, then proves with notarized Developer ID controls from a published Quirky release that the
 * production verifier accepts an entitlement-free signature and refuses each way a signature can be
 * wrong. Controls are test inputs only: production verification takes no control or override.
 * Exits non-zero if any case is accepted or refused for the wrong reason.
 */
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MANIFEST,
  NOTARIZATION_LOG,
  machOProblem,
  packageSigned,
  readPin,
  validateUnsigned
} from './mercury-runtime-artifact.mjs'
import {
  assertNoEntitlements,
  entitlementKeysFromInspection
} from './mercury-runtime-entitlements.mjs'
import {
  assertNotarized,
  entitlementKeys,
  parseEntitlementsPlist,
  signedIdentifier,
  verifyDeveloperIdSignature,
  verifySignature,
  verifySigned
} from './mercury-runtime-signature.mjs'
import { FIXTURE_PROVENANCE, writeUnsignedFixture } from './mercury-runtime-fixture.mjs'

function option(name) {
  const index = process.argv.indexOf(name)
  if (index === -1 || !process.argv[index + 1]) {
    throw new Error(`missing ${name}`)
  }
  return process.argv[index + 1]
}

const unsignedDir = option('--unsigned')
const controls = option('--controls')
const selfSigned = option('--self-signed')
const summary = process.argv.includes('--summary') ? option('--summary') : null
const pin = readPin()
const scratch = mkdtempSync(join(tmpdir(), 'mercury-rehearsal-'))
const results = []

function outcome(run) {
  try {
    run()
    return 'accepted'
  } catch (error) {
    if (typeof error?.code !== 'string') {
      throw error
    }
    return error.code
  }
}

function expect(name, allowed, run) {
  const actual = outcome(run)
  results.push({ name, expected: allowed.join(' or '), actual, ok: allowed.includes(actual) })
}

function codesign(args) {
  const result = spawnSync('/usr/bin/codesign', args, { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`codesign ${args.join(' ')} failed: ${result.stderr}`)
  }
}

function tamper(path) {
  const data = readFileSync(path)
  data[Math.floor(data.length / 3)] ^= 0xff
  writeFileSync(path, data)
}

const entitled = join(controls, 'quirkyd')
const control = ['bin/quirky-sidecar', 'bin/quirky-terminal-host', 'ripgrep/darwin-arm64/rg']
  .map((path) => join(controls, path))
  .find(
    (path) =>
      machOProblem(readFileSync(path)) === null &&
      outcome(() => assertNoEntitlements(entitlementKeys(path))) === 'accepted'
  )
const controlPin = control && {
  ...pin,
  identifier: signedIdentifier(control),
  fork: { ...pin.fork, sha: 'f'.repeat(40) }
}

function copy(name, source = control) {
  const path = join(scratch, name)
  copyFileSync(source, path)
  return path
}

function signedBundle(name, binaryPath) {
  const unsigned = join(scratch, `${name}-unsigned`)
  const out = join(scratch, `${name}-signed`)
  writeUnsignedFixture(unsigned, controlPin, readFileSync(control))
  const { archive, manifest } = packageSigned({
    unsigned: validateUnsigned(unsigned, controlPin),
    signedBinary: readFileSync(binaryPath),
    notarization: { submissionId: 'rehearsal', status: 'Accepted' },
    pin: controlPin,
    provenance: FIXTURE_PROVENANCE
  })
  mkdirSync(out)
  writeFileSync(join(out, manifest.archive.name), archive)
  writeFileSync(join(out, MANIFEST), JSON.stringify(manifest))
  writeFileSync(join(out, NOTARIZATION_LOG), '{}')
  return out
}

try {
  expect(
    'real fork build passes every unsigned check (eligibility last)',
    ['accepted', 'not-eligible'],
    () => validateUnsigned(unsignedDir, pin)
  )
  expect('throwaway-identity signature is refused', ['untrusted-signature'], () =>
    verifySignature(selfSigned, pin)
  )

  expect('malformed entitlement plist is unreadable, not empty', ['entitlements-unreadable'], () =>
    entitlementKeysFromInspection(
      { status: 0, stdout: '<?xml version="1.0"?><plist version="1.0"><dict><key>a</key>' },
      parseEntitlementsPlist
    )
  )
  expect(
    'entitlement plist that is not a dictionary is unreadable',
    ['entitlements-unreadable'],
    () =>
      entitlementKeysFromInspection(
        { status: 0, stdout: '<?xml version="1.0"?><plist version="1.0"><array/></plist>' },
        parseEntitlementsPlist
      )
  )
  const notCode = join(scratch, 'not-code')
  writeFileSync(notCode, 'plain text')
  expect(
    'failed entitlement inspection is unreadable, not empty',
    ['entitlements-unreadable'],
    () => entitlementKeys(notCode)
  )
  const withEntitlements = join(scratch, 'with-entitlements')
  copyFileSync(join(controls, 'bin/quirky-sidecar'), withEntitlements)
  const plist = join(scratch, 'entitlements.plist')
  writeFileSync(
    plist,
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>'
  )
  codesign(['--force', '--sign', '-', '--entitlements', plist, withEntitlements])
  expect('an entitlement we signed in is found and refused', ['entitlements-present'], () =>
    assertNoEntitlements(entitlementKeys(withEntitlements))
  )

  const entitledPin = { ...pin, identifier: signedIdentifier(entitled) }
  expect('control-only: quirkyd identity checks pass before entitlement policy', ['accepted'], () =>
    verifyDeveloperIdSignature(entitled, entitledPin)
  )
  expect(
    'control-only: quirkyd entitlements are refused by the production policy',
    ['entitlements-present'],
    () => verifySignature(entitled, entitledPin)
  )

  expect('an entitlement-free notarized control exists', ['accepted'], () => {
    if (!control) {
      throw Object.assign(new Error('no control'), { code: 'no-entitlement-free-control' })
    }
  })
  if (control) {
    expect('entitlement-free notarized Developer ID control is accepted', ['accepted'], () =>
      verifySignature(control, controlPin)
    )
    expect('another team is refused', ['team-mismatch'], () =>
      verifySignature(control, { ...controlPin, teamId: 'ABCDE12345' })
    )
    expect('another identifier is refused', ['identifier-mismatch'], () =>
      verifySignature(control, { ...controlPin, identifier: 'com.example.other' })
    )
    const adHoc = copy('ad-hoc')
    codesign([
      '--force',
      '--sign',
      '-',
      '--options',
      'runtime',
      '--identifier',
      controlPin.identifier,
      adHoc
    ])
    expect('ad-hoc signature is refused', ['untrusted-signature'], () =>
      verifySignature(adHoc, controlPin)
    )
    expect('ad-hoc signature has no notarization ticket', ['not-notarized'], () =>
      assertNotarized(adHoc)
    )
    const tampered = copy('tampered')
    tamper(tampered)
    expect('modified signed binary is refused', ['signature-invalid'], () =>
      verifySignature(tampered, controlPin)
    )
    expect('signed bundle around the control verifies end to end', ['accepted'], () =>
      verifySigned(signedBundle('good', control), controlPin)
    )
    expect('bundle around a modified binary is refused', ['signature-invalid'], () =>
      verifySigned(signedBundle('tampered', tampered), controlPin)
    )
    expect('bundle around an ad-hoc binary is refused', ['untrusted-signature'], () =>
      verifySigned(signedBundle('ad-hoc', adHoc), controlPin)
    )
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

const table = [
  `Control: ${control ? control.slice(controls.length + 1) : 'none found'}. Signed Mercury end-to-end proof stays pending until the authorized signing job runs.`,
  '',
  '| Case | Expected | Actual | Result |',
  '| --- | --- | --- | --- |',
  ...results.map(
    ({ name, expected, actual, ok }) =>
      `| ${name} | ${expected} | ${actual} | ${ok ? 'pass' : 'FAIL'} |`
  )
].join('\n')
console.log(table)
if (summary) {
  appendFileSync(summary, `## Mercury artifact gate rehearsal\n\n${table}\n`)
}
if (results.some(({ ok }) => !ok)) {
  process.exit(1)
}
