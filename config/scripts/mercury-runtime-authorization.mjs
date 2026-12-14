/**
 * Decides whether a workflow run may load Mercury signing material.
 *
 * Signing needs every one of: a run of trusted reviewed code (a fast-forward push to the
 * integration branch that changes only the signing request, or a manual dispatch of a protected
 * ref), a reviewed signing request naming the pinned fork commit and the exact unsigned bytes, and
 * a signing environment that enforces reviewer approval and a branch policy. Each refusal throws a
 * coded MercuryRuntimeError.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MANIFEST,
  TRUSTED_REPOSITORY,
  check,
  parseJson,
  sha256,
  validateUnsigned
} from './mercury-runtime-artifact.mjs'

export const SIGNING_REQUEST_PATH = 'config/mercury-runtime/signing-request.json'
export const SIGNING_ENVIRONMENT = 'mercury-signing'
export const PUSH_REF = 'refs/heads/avatar-bots-mercury'
export const DISPATCH_REFS = Object.freeze(['refs/heads/main', PUSH_REF])

const SHA = /^[0-9a-f]{40}$/
const SHA256 = /^[0-9a-f]{64}$/

/** Parses the reviewed signing request and requires it to name the pinned fork commit. */
export function parseSigningRequest(text, pin) {
  const request = parseJson(text, 'signing request')
  check(
    typeof request === 'object' &&
      request !== null &&
      request.schemaVersion === 1 &&
      SHA.test(request.fork?.sha ?? '') &&
      SHA256.test(request.unsignedBinarySha256 ?? '') &&
      SHA256.test(request.buildRecordSha256 ?? ''),
    'request-invalid',
    'signing request must be {schemaVersion: 1, fork: {repository, sha}, unsignedBinarySha256, buildRecordSha256}'
  )
  check(
    request.fork.repository === pin.fork.repository && request.fork.sha === pin.fork.sha,
    'request-mismatch',
    `signing request names ${request.fork.repository}@${request.fork.sha}, pin requires ${pin.fork.repository}@${pin.fork.sha}`
  )
  return request
}

/**
 * Refuses unless the run is trusted reviewed code: the trusted repository, the workflow file from
 * the checked-out commit, and either a fast-forward push to the integration branch whose only
 * change is the signing request, or a manual dispatch of a protected ref.
 */
export function assertTrustedRun(env, changedFiles = []) {
  check(env.GITHUB_REPOSITORY === TRUSTED_REPOSITORY, 'untrusted-run', 'repository is not trusted')
  check(
    SHA.test(env.GITHUB_SHA ?? '') && env.GITHUB_SHA === env.GITHUB_WORKFLOW_SHA,
    'untrusted-run',
    'workflow file must come from the checked-out commit'
  )
  if (env.GITHUB_EVENT_NAME === 'push') {
    check(env.GITHUB_REF === PUSH_REF, 'untrusted-run', `push to ${env.GITHUB_REF} may not sign`)
    check(
      env.MERCURY_PUSH_COMPARE === 'ahead',
      'untrusted-run',
      'signing push must fast-forward an existing branch'
    )
    check(
      changedFiles.length === 1 && changedFiles[0] === SIGNING_REQUEST_PATH,
      'untrusted-run',
      `signing push must change only ${SIGNING_REQUEST_PATH}; it changed ${changedFiles.join(', ') || 'nothing'}`
    )
    return
  }
  check(
    env.GITHUB_EVENT_NAME === 'workflow_dispatch' && DISPATCH_REFS.includes(env.GITHUB_REF),
    'untrusted-run',
    `${env.GITHUB_EVENT_NAME} of ${env.GITHUB_REF} may not sign`
  )
}

/**
 * Validates the unsigned build and requires its binary and build record to be the exact bytes the
 * signing request approved.
 */
export function authorizeArtifact(dir, pin, request) {
  const unsigned = validateUnsigned(dir, pin)
  check(
    sha256(unsigned.files.get(pin.binary)) === request.unsignedBinarySha256,
    'request-mismatch',
    'built binary differs from the binary the signing request approved'
  )
  check(
    sha256(unsigned.files.get('mercury-build.json')) === request.buildRecordSha256,
    'request-mismatch',
    'build record differs from the record the signing request approved'
  )
  return unsigned
}

/** The signing request that would approve this unsigned build, for a reviewer to commit. */
export function requestFor(dir, pin) {
  const { files } = validateUnsigned(dir, pin)
  return {
    schemaVersion: 1,
    fork: { repository: pin.fork.repository, sha: pin.fork.sha },
    unsignedBinarySha256: sha256(files.get(pin.binary)),
    buildRecordSha256: sha256(files.get('mercury-build.json'))
  }
}

/**
 * Refuses unless the signing environment (GitHub REST shape) requires at least one reviewer, does
 * not let admins bypass it, and deploys only from explicitly named allowed branches.
 */
export function assertProtectedEnvironment(
  environment,
  branchPolicies,
  allowedRefs = DISPATCH_REFS
) {
  check(
    environment?.name === SIGNING_ENVIRONMENT,
    'environment-unprotected',
    `environment ${SIGNING_ENVIRONMENT} does not exist`
  )
  check(
    environment.can_admins_bypass === false,
    'environment-unprotected',
    'admins can bypass the signing environment'
  )
  const reviewers = (environment.protection_rules ?? []).find(
    (rule) => rule.type === 'required_reviewers'
  )
  check(
    Array.isArray(reviewers?.reviewers) && reviewers.reviewers.length > 0,
    'environment-unprotected',
    'signing environment requires no reviewer'
  )
  const policy = environment.deployment_branch_policy
  check(
    policy?.custom_branch_policies === true && policy.protected_branches === false,
    'environment-unprotected',
    'signing environment must deploy only from named branches'
  )
  const allowed = new Set(allowedRefs.map((ref) => ref.replace(/^refs\/heads\//, '')))
  const policies = branchPolicies?.branch_policies
  check(
    Array.isArray(policies) &&
      policies.length > 0 &&
      policies.every((entry) => (entry.type ?? 'branch') === 'branch' && allowed.has(entry.name)),
    'environment-unprotected',
    `signing environment must allow only ${[...allowed].join(', ')}`
  )
}

/**
 * Checks the pinned rollback against the fork's releases (GitHub REST shape). With `kind: 'none'`
 * the fork must hold no managed runtime release yet; otherwise the pin must name the newest
 * published one. Returns the release to download, or null for a first qualification.
 */
export function assertRollbackState(rollback, releases) {
  const managed = releases
    .filter((release) => !release.draft && release.assets?.some((asset) => asset.name === MANIFEST))
    .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)))
  if (rollback.kind === 'none') {
    check(
      managed.length === 0,
      'rollback-required',
      `the fork already has managed runtime release ${managed[0]?.tag_name}; pin it as the rollback`
    )
    return null
  }
  const target = managed.find((release) => release.tag_name === rollback.tag)
  check(
    target !== undefined,
    'rollback-missing',
    `rollback release ${rollback.tag} is not retained`
  )
  check(
    managed[0] === target,
    'rollback-stale',
    `rollback must be the newest qualified release ${managed[0].tag_name}, not ${rollback.tag}`
  )
  return target
}

/** Refuses unless the downloaded rollback bundle still has the digests the pin recorded. */
export function assertRollbackRetained(dir, rollback) {
  const manifestBytes = readFileSync(join(dir, MANIFEST))
  check(
    sha256(manifestBytes) === rollback.manifestSha256,
    'rollback-missing',
    'retained rollback manifest differs from the pin'
  )
  const manifest = parseJson(manifestBytes.toString('utf8'), MANIFEST)
  check(
    manifest?.version === rollback.version &&
      /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/.test(manifest?.archive?.name ?? ''),
    'rollback-missing',
    'retained rollback manifest does not describe the pinned version'
  )
  const archive = readFileSync(join(dir, manifest.archive.name))
  check(
    manifest.archive.sha256 === rollback.archiveSha256 &&
      sha256(archive) === rollback.archiveSha256,
    'rollback-missing',
    'retained rollback archive differs from the pin'
  )
}
