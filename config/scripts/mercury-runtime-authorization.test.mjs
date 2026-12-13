import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MANIFEST, parsePin, readPin, sha256 } from './mercury-runtime-artifact.mjs'
import {
  SIGNING_REQUEST_PATH,
  assertProtectedEnvironment,
  assertRollbackRetained,
  assertRollbackState,
  assertTrustedRun,
  authorizeArtifact,
  parseSigningRequest,
  requestFor
} from './mercury-runtime-authorization.mjs'
import { syntheticMachO, writeUnsignedFixture } from './mercury-runtime-fixture.mjs'

const pin = readPin()
let scratch

function dir() {
  scratch = mkdtempSync(join(tmpdir(), 'mercury-authorization-test-'))
  return scratch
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

describe('trusted run', () => {
  const sha = 'a'.repeat(40)
  const base = { GITHUB_REPOSITORY: 'zpyoung/quirky', GITHUB_SHA: sha, GITHUB_WORKFLOW_SHA: sha }
  const push = {
    ...base,
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: 'refs/heads/avatar-bots-mercury',
    MERCURY_PUSH_COMPARE: 'ahead'
  }
  const dispatch = {
    ...base,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main'
  }

  it('accepts a fast-forward push that changes only the signing request, and a protected dispatch', () => {
    expect(code(() => assertTrustedRun(push, [SIGNING_REQUEST_PATH]))).toBe('accepted')
    expect(code(() => assertTrustedRun(dispatch))).toBe('accepted')
  })

  it.each([
    [
      'a pull request',
      { ...push, GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1/merge' }
    ],
    ['a push to another branch', { ...push, GITHUB_REF: 'refs/heads/feature' }],
    ['a push to main', { ...push, GITHUB_REF: 'refs/heads/main' }],
    ['a tag push', { ...push, GITHUB_REF: 'refs/tags/mercury-v1' }],
    ['a force push', { ...push, MERCURY_PUSH_COMPARE: 'diverged' }],
    ['a dispatch of a feature branch', { ...dispatch, GITHUB_REF: 'refs/heads/feature' }],
    ['a dispatch of a tag', { ...dispatch, GITHUB_REF: 'refs/tags/v1' }],
    ['another repository', { ...push, GITHUB_REPOSITORY: 'someone/quirky' }],
    ['a workflow file from another commit', { ...push, GITHUB_WORKFLOW_SHA: 'b'.repeat(40) }],
    ['a scheduled run', { ...dispatch, GITHUB_EVENT_NAME: 'schedule' }]
  ])('refuses %s', (_, env) => {
    expect(code(() => assertTrustedRun(env, [SIGNING_REQUEST_PATH]))).toBe('untrusted-run')
  })

  it('refuses a signing push that also changes anything else', () => {
    for (const changed of [
      [],
      ['config/mercury-runtime/release-pin.json'],
      [SIGNING_REQUEST_PATH, 'config/scripts/mercury-runtime-sign.sh']
    ]) {
      expect(
        code(() => assertTrustedRun(push, changed)),
        changed.join()
      ).toBe('untrusted-run')
    }
  })
})

describe('signing request', () => {
  it('approves only the exact unsigned bytes of the pinned fork commit', () => {
    const path = dir()
    writeUnsignedFixture(path, pin, syntheticMachO())
    const request = requestFor(path, pin)
    expect(
      code(() => authorizeArtifact(path, pin, parseSigningRequest(JSON.stringify(request), pin)))
    ).toBe('accepted')
    for (const change of [
      { unsignedBinarySha256: '0'.repeat(64) },
      { buildRecordSha256: '0'.repeat(64) }
    ]) {
      expect(code(() => authorizeArtifact(path, pin, { ...request, ...change }))).toBe(
        'request-mismatch'
      )
    }
    const otherCommit = { ...request, fork: { ...request.fork, sha: 'e'.repeat(40) } }
    expect(code(() => parseSigningRequest(JSON.stringify(otherCommit), pin))).toBe(
      'request-mismatch'
    )
    expect(
      code(() =>
        parseSigningRequest(JSON.stringify({ ...request, unsignedBinarySha256: 'latest' }), pin)
      )
    ).toBe('request-invalid')
  })

  it('cannot produce a request for an interim build', () => {
    const path = dir()
    writeUnsignedFixture(path, pin, syntheticMachO(), { eligibleForSigning: false })
    expect(code(() => requestFor(path, pin))).toBe('not-eligible')
  })
})

describe('signing environment', () => {
  const protectedEnvironment = {
    name: 'mercury-signing',
    can_admins_bypass: false,
    protection_rules: [
      { type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { login: 'owner' } }] }
    ],
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true }
  }
  const policies = {
    branch_policies: [
      { name: 'avatar-bots-mercury', type: 'branch' },
      { name: 'main', type: 'branch' }
    ]
  }

  it('accepts reviewer approval with named branches', () => {
    expect(code(() => assertProtectedEnvironment(protectedEnvironment, policies))).toBe('accepted')
  })

  it.each([
    ['a missing environment', {}, policies],
    ['protection fields the token cannot see', { name: 'mercury-signing' }, policies],
    ['admin bypass', { ...protectedEnvironment, can_admins_bypass: true }, policies],
    ['no required reviewer', { ...protectedEnvironment, protection_rules: [] }, policies],
    [
      'an empty reviewer list',
      {
        ...protectedEnvironment,
        protection_rules: [{ type: 'required_reviewers', reviewers: [] }]
      },
      policies
    ],
    [
      'any branch may deploy',
      { ...protectedEnvironment, deployment_branch_policy: null },
      policies
    ],
    [
      'any protected branch may deploy',
      {
        ...protectedEnvironment,
        deployment_branch_policy: { protected_branches: true, custom_branch_policies: false }
      },
      policies
    ],
    [
      'a wildcard branch policy',
      protectedEnvironment,
      { branch_policies: [{ name: '*', type: 'branch' }] }
    ],
    [
      'an extra branch',
      protectedEnvironment,
      { branch_policies: [...policies.branch_policies, { name: 'feature', type: 'branch' }] }
    ],
    ['a tag policy', protectedEnvironment, { branch_policies: [{ name: 'main', type: 'tag' }] }],
    ['no branch policies', protectedEnvironment, { branch_policies: [] }]
  ])('refuses %s', (_, environment, branchPolicies) => {
    expect(code(() => assertProtectedEnvironment(environment, branchPolicies))).toBe(
      'environment-unprotected'
    )
  })
})

describe('rollback', () => {
  const release = (tag, publishedAt, { draft = false, managed = true } = {}) => ({
    tag_name: tag,
    draft,
    published_at: publishedAt,
    assets: managed
      ? [{ name: MANIFEST }, { name: 'mercury-gateway-0.3.0-darwin-arm64.tar.gz' }]
      : [{ name: 'notes.txt' }]
  })
  const none = { kind: 'none', reason: 'first managed Mercury qualification' }
  const previous = {
    kind: 'release',
    tag: 'mercury-runtime-v0.3.0-aaaaaaaaaaaa',
    version: '0.3.0',
    manifestSha256: '1'.repeat(64),
    archiveSha256: '2'.repeat(64)
  }

  it('bootstraps only while the fork holds no managed runtime release', () => {
    expect(assertRollbackState(none, [])).toBeNull()
    expect(
      assertRollbackState(none, [
        release('v0.2.0', '2026-12-01T00:00:00Z', { managed: false }),
        release(previous.tag, '2026-12-02T00:00:00Z', { draft: true })
      ])
    ).toBeNull()
    expect(
      code(() => assertRollbackState(none, [release(previous.tag, '2026-12-02T00:00:00Z')]))
    ).toBe('rollback-required')
  })

  it('refuses a promotion whose previous qualified release is missing, a draft or not the newest', () => {
    expect(
      assertRollbackState(previous, [release(previous.tag, '2026-12-02T00:00:00Z')]).tag_name
    ).toBe(previous.tag)
    expect(code(() => assertRollbackState(previous, []))).toBe('rollback-missing')
    expect(
      code(() =>
        assertRollbackState(previous, [
          release(previous.tag, '2026-12-02T00:00:00Z', { draft: true })
        ])
      )
    ).toBe('rollback-missing')
    expect(
      code(() =>
        assertRollbackState(previous, [
          release(previous.tag, '2026-12-02T00:00:00Z', { managed: false })
        ])
      )
    ).toBe('rollback-missing')
    const newer = release('mercury-runtime-v0.4.0-bbbbbbbbbbbb', '2026-12-09T00:00:00Z')
    expect(
      code(() =>
        assertRollbackState(previous, [release(previous.tag, '2026-12-02T00:00:00Z'), newer])
      )
    ).toBe('rollback-stale')
  })

  it('refuses a pin that leaves the rollback implicit', () => {
    for (const rollback of [
      null,
      {},
      { kind: 'none' },
      { kind: 'none', reason: 'x', tag: 'y' },
      { ...previous, manifestSha256: 'latest' }
    ]) {
      expect(
        code(() => parsePin(JSON.stringify({ ...pin, rollback }))),
        JSON.stringify(rollback)
      ).toBe('pin-invalid')
    }
  })

  it('refuses retained assets whose manifest, version or archive changed', () => {
    const path = dir()
    const archive = Buffer.from('archive bytes')
    const manifest = JSON.stringify({
      version: '0.3.0',
      archive: { name: 'mercury-gateway.tar.gz', sha256: sha256(archive) }
    })
    writeFileSync(join(path, MANIFEST), manifest)
    writeFileSync(join(path, 'mercury-gateway.tar.gz'), archive)
    const pinned = { ...previous, manifestSha256: sha256(manifest), archiveSha256: sha256(archive) }
    expect(code(() => assertRollbackRetained(path, pinned))).toBe('accepted')
    expect(
      code(() => assertRollbackRetained(path, { ...pinned, manifestSha256: '0'.repeat(64) }))
    ).toBe('rollback-missing')
    expect(code(() => assertRollbackRetained(path, { ...pinned, version: '0.2.0' }))).toBe(
      'rollback-missing'
    )
    writeFileSync(join(path, 'mercury-gateway.tar.gz'), 'replaced')
    expect(code(() => assertRollbackRetained(path, pinned))).toBe('rollback-missing')
  })
})
