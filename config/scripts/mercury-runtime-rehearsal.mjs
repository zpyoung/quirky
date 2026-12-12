#!/usr/bin/env node
/**
 * macOS-only, secret-free rehearsal of the Mercury artifact gate. Validates the real unsigned fork
 * build, then proves that verification accepts a genuinely notarized Developer ID binary and refuses
 * each way a signature can be wrong. Exits non-zero if any case is accepted or refused for the wrong
 * reason.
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
  packageSigned,
  readPin,
  validateUnsigned
} from './mercury-runtime-artifact.mjs'
import {
  assertNotarized,
  entitlementKeys,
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
const fixtureBinary = option('--fixture')
const selfSigned = option('--self-signed')
const summary = process.argv.includes('--summary') ? option('--summary') : null
const pin = readPin()
// quirkyd carries its own entitlements; the control pins them so only the signature is under test.
const fixturePin = {
  ...pin,
  identifier: 'quirkyd',
  entitlements: entitlementKeys(fixtureBinary),
  fork: { ...pin.fork, sha: 'f'.repeat(40) }
}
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

function copy(name, source = fixtureBinary) {
  const path = join(scratch, name)
  copyFileSync(source, path)
  return path
}

function codesign(args) {
  const result = spawnSync('/usr/bin/codesign', args, { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`codesign ${args.join(' ')} failed: ${result.stderr}`)
  }
}

function tamper(path) {
  const data = readFileSync(path)
  const offset = Math.floor(data.length / 3)
  data[offset] ^= 0xff
  writeFileSync(path, data)
}

function signedBundle(name, binaryPath) {
  const unsigned = join(scratch, `${name}-unsigned`)
  const out = join(scratch, `${name}-signed`)
  const binary = readFileSync(fixtureBinary)
  writeUnsignedFixture(unsigned, fixturePin, binary)
  const { archive, manifest } = packageSigned({
    unsigned: validateUnsigned(unsigned, fixturePin),
    signedBinary: readFileSync(binaryPath),
    notarization: { submissionId: 'rehearsal', status: 'Accepted' },
    pin: fixturePin,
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
  expect('notarized Developer ID control is accepted', ['accepted'], () =>
    verifySignature(fixtureBinary, fixturePin)
  )
  expect('another team is refused', ['team-mismatch'], () =>
    verifySignature(fixtureBinary, { ...fixturePin, teamId: 'ABCDE12345' })
  )
  expect('entitlements the pin does not allow are refused', ['entitlements-present'], () =>
    verifySignature(fixtureBinary, { ...fixturePin, entitlements: [] })
  )
  expect('another identifier is refused', ['identifier-mismatch'], () =>
    verifySignature(fixtureBinary, { ...fixturePin, identifier: 'com.example.other' })
  )
  const adHoc = copy('ad-hoc')
  codesign(['--force', '--sign', '-', '--options', 'runtime', '--identifier', 'quirkyd', adHoc])
  expect('ad-hoc signature is refused', ['untrusted-signature'], () =>
    verifySignature(adHoc, fixturePin)
  )
  expect('ad-hoc signature has no notarization ticket', ['not-notarized'], () =>
    assertNotarized(adHoc)
  )
  const tampered = copy('tampered')
  tamper(tampered)
  expect('modified signed binary is refused', ['signature-invalid'], () =>
    verifySignature(tampered, fixturePin)
  )

  const good = signedBundle('good', fixtureBinary)
  expect('signed bundle with the notarized control verifies end to end', ['accepted'], () =>
    verifySigned(good, fixturePin)
  )
  expect('bundle around a modified binary is refused', ['signature-invalid'], () =>
    verifySigned(signedBundle('tampered', tampered), fixturePin)
  )
  expect('bundle around an ad-hoc binary is refused', ['untrusted-signature'], () =>
    verifySigned(signedBundle('ad-hoc', adHoc), fixturePin)
  )
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

const table = [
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
