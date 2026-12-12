import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { readArchive, writeArchive } from './mercury-runtime-archive.mjs'
import {
  BUILD_RECORD,
  MANIFEST,
  NOTARIZATION_LOG,
  assertTrustedRun,
  checkSigned,
  packageSigned,
  parsePin,
  planStage,
  readPin,
  sha256,
  validateUnsigned
} from './mercury-runtime-artifact.mjs'
import {
  FIXTURE_PROVENANCE,
  syntheticMachO,
  writeUnsignedFixture
} from './mercury-runtime-fixture.mjs'

const pin = readPin()
const binary = syntheticMachO()
const signedBinary = Buffer.concat([binary, Buffer.from('signature')])
const accepted = { submissionId: 'submission', status: 'Accepted' }
let scratch

function dir(name) {
  scratch ??= mkdtempSync(join(tmpdir(), 'mercury-artifact-test-'))
  return join(scratch, name)
}

afterEach(() => {
  if (scratch) {
    rmSync(scratch, { recursive: true, force: true })
    scratch = undefined
  }
})

function code(run) {
  try {
    run()
  } catch (error) {
    return error.code
  }
  return 'accepted'
}

function signedDir(name, mutate = () => {}) {
  const unsignedPath = dir(`${name}-unsigned`)
  writeUnsignedFixture(unsignedPath, pin, binary)
  const { archive, manifest } = packageSigned({
    unsigned: validateUnsigned(unsignedPath, pin),
    signedBinary,
    notarization: accepted,
    pin,
    provenance: FIXTURE_PROVENANCE
  })
  const out = dir(`${name}-signed`)
  mkdirSync(out)
  const state = { archive, manifest, out }
  mutate(state)
  writeFileSync(join(out, state.manifest.archive.name), state.archive)
  writeFileSync(join(out, MANIFEST), JSON.stringify(state.manifest))
  writeFileSync(join(out, NOTARIZATION_LOG), '{}')
  return out
}

describe('pin and run trust', () => {
  it('refuses a pin that names a branch or short SHA instead of a commit', () => {
    for (const sha of ['main', 'cda9167']) {
      const text = JSON.stringify({ ...pin, fork: { ...pin.fork, sha } })
      expect(code(() => parsePin(text))).toBe('pin-mutable-ref')
    }
  })

  it('allows signing only from a manual dispatch of a protected ref', () => {
    const trusted = {
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_REPOSITORY: 'zpyoung/quirky',
      GITHUB_REF: 'refs/heads/avatar-bots-mercury',
      GITHUB_SHA: 'a'.repeat(40),
      GITHUB_WORKFLOW_SHA: 'a'.repeat(40)
    }
    expect(code(() => assertTrustedRun(trusted))).toBe('accepted')
    for (const change of [
      { GITHUB_EVENT_NAME: 'pull_request' },
      { GITHUB_REPOSITORY: 'someone/quirky' },
      { GITHUB_REF: 'refs/heads/feature' },
      { GITHUB_REF: 'refs/tags/v1' },
      { GITHUB_WORKFLOW_SHA: 'b'.repeat(40) }
    ]) {
      expect(
        code(() => assertTrustedRun({ ...trusted, ...change })),
        JSON.stringify(change)
      ).toBe('untrusted-run')
    }
  })
})

describe('unsigned fork output', () => {
  it('accepts the agreed layout', () => {
    const path = dir('good')
    writeUnsignedFixture(path, pin, binary)
    expect(code(() => validateUnsigned(path, pin))).toBe('accepted')
  })

  it.each([
    [
      'an interim build without the execution policy',
      {
        runtimeAuthorization: {
          contract: 'execution-policy-v1',
          required: true,
          supportedVersions: []
        }
      },
      'not-eligible'
    ],
    ['a build not marked eligible', { eligibleForSigning: false }, 'not-eligible'],
    [
      'an optional execution policy',
      {
        runtimeAuthorization: {
          contract: 'execution-policy-v1',
          required: false,
          supportedVersions: [1]
        }
      },
      'not-eligible'
    ],
    [
      'another fork commit',
      { fork: { repository: pin.fork.repository, sha: 'e'.repeat(40) } },
      'pin-mismatch'
    ],
    ['another target', { target: 'x86_64-apple-darwin' }, 'pin-mismatch']
  ])('refuses %s', (_, overrides, expected) => {
    const path = dir('build')
    writeUnsignedFixture(path, pin, binary, overrides)
    expect(code(() => validateUnsigned(path, pin))).toBe(expected)
  })

  it('refuses a missing notice, an extra file, a symlink, digest drift and a non-arm64 binary', () => {
    const missing = dir('missing')
    const build = writeUnsignedFixture(missing, pin, binary)
    rmSync(join(missing, 'RELIQUARY-NOTICE'))
    writeFileSync(
      join(missing, BUILD_RECORD),
      JSON.stringify({
        ...build,
        files: build.files.filter((file) => file.name !== 'RELIQUARY-NOTICE')
      })
    )
    expect(code(() => validateUnsigned(missing, pin))).toBe('missing-notice')

    const extra = dir('extra')
    writeUnsignedFixture(extra, pin, binary)
    writeFileSync(join(extra, 'payload.dylib'), 'x')
    expect(code(() => validateUnsigned(extra, pin))).toBe('unexpected-file')

    const linked = dir('linked')
    writeUnsignedFixture(linked, pin, binary)
    rmSync(join(linked, 'LICENSE'))
    symlinkSync('/etc/hosts', join(linked, 'LICENSE'))
    expect(code(() => validateUnsigned(linked, pin))).toBe('not-regular-file')

    const drift = dir('drift')
    writeUnsignedFixture(drift, pin, binary)
    writeFileSync(join(drift, 'SOURCE-OFFER'), 'edited after the build')
    expect(code(() => validateUnsigned(drift, pin))).toBe('digest-mismatch')

    const intel = Buffer.from(binary)
    intel.writeUInt32LE(0x01000007, 4)
    const wrongArch = dir('intel')
    writeUnsignedFixture(wrongArch, pin, intel)
    expect(code(() => validateUnsigned(wrongArch, pin))).toBe('binary-not-arm64')
  })
})

describe('signed bundle', () => {
  it('packages deterministically and chains signed, unsigned and archive digests', () => {
    const first = signedDir('first')
    const second = signedDir('second')
    const manifest = JSON.parse(readFileSync(join(first, MANIFEST), 'utf8'))
    expect(readFileSync(join(first, manifest.archive.name))).toEqual(
      readFileSync(join(second, manifest.archive.name))
    )
    expect(manifest.binary).toMatchObject({
      sha256: sha256(signedBinary),
      unsignedSha256: sha256(binary),
      teamId: pin.teamId
    })
    expect(code(() => checkSigned(first, pin))).toBe('accepted')
  })

  it('refuses to package a notarization that was not accepted', () => {
    const path = dir('rejected')
    writeUnsignedFixture(path, pin, binary)
    const run = () =>
      packageSigned({
        unsigned: validateUnsigned(path, pin),
        signedBinary,
        notarization: { submissionId: 'x', status: 'Invalid' },
        pin,
        provenance: FIXTURE_PROVENANCE
      })
    expect(code(run)).toBe('not-notarized')
  })

  it.each([
    [
      'manifest field drift',
      ({ manifest }) => (manifest.minimumQuirkyBuild = '2026.1201.0'),
      'manifest-drift'
    ],
    [
      'a wrong archive digest',
      ({ manifest }) => (manifest.archive.sha256 = '0'.repeat(64)),
      'digest-mismatch'
    ],
    [
      'a wrong signed binary digest',
      ({ manifest }) => (manifest.binary.sha256 = '0'.repeat(64)),
      'digest-mismatch'
    ],
    [
      'a rollback the pin does not name',
      ({ manifest }) =>
        (manifest.rollback = {
          version: '0.2.0',
          tag: 'old',
          manifestSha256: '1'.repeat(64),
          archiveSha256: '2'.repeat(64)
        }),
      'rollback-mismatch'
    ],
    [
      'an unnotarized record',
      ({ manifest }) => (manifest.binary.notarization.status = 'In Progress'),
      'not-notarized'
    ],
    [
      'an archive missing a notice',
      (state) => {
        const members = readArchive(state.archive)
        members.delete('THIRD-PARTY-NOTICES')
        state.archive = writeArchive(members)
        state.manifest.archive = {
          ...state.manifest.archive,
          sha256: sha256(state.archive),
          size: state.archive.length
        }
        state.manifest.files = state.manifest.files.filter(
          (file) => file.path !== 'THIRD-PARTY-NOTICES'
        )
      },
      'missing-notice'
    ]
  ])('refuses %s', (_, mutate, expected) => {
    expect(code(() => checkSigned(signedDir('mutated', mutate), pin))).toBe(expected)
  })
})

describe('archive reader', () => {
  function tarEntry(name, type = '0', body = Buffer.alloc(0)) {
    const header = Buffer.alloc(512)
    header.write(name, 0)
    header.write('0000644\0', 100)
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124)
    header.write('00000000000\0', 136)
    header.write(type, 156)
    header.write('ustar\0', 257, 'latin1')
    header.write('00', 263)
    header.fill(0x20, 148, 156)
    const sum = header.reduce((total, byte) => total + byte, 0)
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1')
    return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)])
  }
  const archive = (...entries) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]))

  it.each([
    ['path traversal', archive(tarEntry('../escape')), 'archive-unsafe-path'],
    ['an absolute path', archive(tarEntry('/etc/passwd')), 'archive-unsafe-path'],
    ['a symlink', archive(tarEntry('LICENSE', '2')), 'archive-unsupported-entry'],
    ['a hard link', archive(tarEntry('LICENSE', '1')), 'archive-unsupported-entry'],
    [
      'a duplicate member',
      archive(tarEntry('LICENSE'), tarEntry('LICENSE')),
      'archive-duplicate-entry'
    ],
    [
      'a truncated archive',
      gzipSync(tarEntry('LICENSE', '0', Buffer.alloc(10)).subarray(0, 520)),
      'archive-malformed'
    ]
  ])('refuses %s', (_, data, expected) => {
    expect(code(() => readArchive(data))).toBe(expected)
  })
})

describe('stage plan', () => {
  const asRelease = (tag, out, draft = true) => {
    const manifest = JSON.parse(readFileSync(join(out, MANIFEST), 'utf8'))
    return {
      tag_name: tag,
      draft,
      assets: [
        { name: manifest.archive.name, digest: `sha256:${manifest.archive.sha256}` },
        { name: MANIFEST, digest: `sha256:${sha256(readFileSync(join(out, MANIFEST)))}` },
        {
          name: NOTARIZATION_LOG,
          digest: `sha256:${sha256(readFileSync(join(out, NOTARIZATION_LOG)))}`
        }
      ]
    }
  }

  it('stages once, accepts an identical retry and refuses to replace different assets', () => {
    const out = signedDir('stage')
    const plan = planStage(out, pin, [])
    expect(plan).toMatchObject({
      state: 'new',
      tag: `mercury-runtime-v0.3.0-${pin.fork.sha.slice(0, 12)}`
    })
    expect(planStage(out, pin, [asRelease(plan.tag, out)]).state).toBe('identical')
    const changed = asRelease(plan.tag, out)
    changed.assets[0].digest = `sha256:${'9'.repeat(64)}`
    expect(code(() => planStage(out, pin, [changed]))).toBe('release-conflict')
  })

  it('refuses to stage when the pinned rollback target is no longer retained', () => {
    const previous = signedDir('previous')
    const previousManifest = JSON.parse(readFileSync(join(previous, MANIFEST), 'utf8'))
    const rollback = {
      version: '0.2.0',
      tag: 'mercury-runtime-v0.2.0-previous',
      manifestSha256: sha256(readFileSync(join(previous, MANIFEST))),
      archiveSha256: previousManifest.archive.sha256
    }
    const withRollback = { ...pin, rollback }
    const out = signedDir('next', ({ manifest }) => (manifest.rollback = rollback))
    const retained = asRelease(rollback.tag, previous, false)
    expect(planStage(out, withRollback, [retained]).state).toBe('new')
    expect(code(() => planStage(out, withRollback, []))).toBe('rollback-missing')
    expect(code(() => planStage(out, withRollback, [{ ...retained, draft: true }]))).toBe(
      'rollback-missing'
    )
  })
})
