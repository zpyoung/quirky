import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fetchReleases, latestStableDesktopReleaseTag } from './latest-stable-release.mjs'
import { isTagBuiltFromCurrentRef } from './publish-complete-draft-releases.mjs'
import { highestForkSuffixForRc, highestRcForBase } from './release-rc-history.mjs'
import { DESKTOP_RC_TAG, DESKTOP_STABLE_TAG } from './release-tag-patterns.mjs'

const BUMP_INDEX = { major: 0, minor: 1, patch: 2 }
const MAX_RC = 999_999_999
const VALID_SUFFIX = /^(?:0|[1-9][0-9]*|[0-9A-Za-z]*[A-Za-z][0-9A-Za-z]*)$/

function baseParts(version) {
  const parts = version.split('-', 1)[0].split('.').map(Number)
  if (!parts.every(Number.isSafeInteger)) {
    throw new Error(`Version ${version} exceeds the npm semver numeric range.`)
  }
  return parts
}

function isNewer(version, floor) {
  const left = baseParts(version)
  const right = baseParts(floor)
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) {
      return left[i] > right[i]
    }
  }
  return false
}

function bump(version, kind) {
  const parts = baseParts(version)
  const index = BUMP_INDEX[kind]
  parts[index] += 1
  if (!Number.isSafeInteger(parts[index])) {
    throw new Error(`Bumping ${version} exceeds the npm semver numeric range.`)
  }
  for (let i = index + 1; i < parts.length; i += 1) {
    parts[i] = 0
  }
  return parts.join('.')
}

function validateSuffix(suffix) {
  if (/\s/.test(suffix) || !VALID_SUFFIX.test(suffix)) {
    throw new Error(
      'version_suffix must be alphanumeric without leading zeroes on a numeric identifier.'
    )
  }
}

function explicitReleaseVersion(version, suffix, floor, cwd) {
  const tag = `v${version}`
  const [base, prerelease] = version.split('-')
  const [, rcText, embeddedSuffix] = prerelease?.split('.') ?? []
  const rc = Number(rcText)
  if (
    /\s/.test(version) ||
    (!DESKTOP_STABLE_TAG.test(tag) && (!DESKTOP_RC_TAG.test(tag) || rc > MAX_RC))
  ) {
    throw new Error(
      'version must be X.Y.Z, X.Y.Z-rc.N, or X.Y.Z-rc.N.suffix (at most nine RC digits).'
    )
  }
  if (suffix && (!prerelease || embeddedSuffix)) {
    throw new Error(`version_suffix applies only to a bare X.Y.Z-rc.N version, got: ${version}.`)
  }
  if (suffix || embeddedSuffix) {
    validateSuffix(suffix || embeddedSuffix)
  }
  if (!isNewer(version, floor)) {
    throw new Error(
      `Refusing explicit version ${version}: not greater than latest stable ${floor}.`
    )
  }
  if (!prerelease) {
    return version
  }

  const highestRc = highestRcForBase(base, { cwd })
  if (highestRc !== null) {
    if (!suffix && !embeddedSuffix) {
      throw new Error(
        `Refusing bare explicit version ${version}: a fork .zy release series already exists for ${base}. Pass version_suffix=zyNN.`
      )
    }
    // An anchored fork build may reuse its RC number but must advance the fixed-width suffix.
    const forkSuffix = /^zy([0-9]{2})$/.exec(suffix)
    const advancesSuffix =
      rc === highestRc &&
      forkSuffix &&
      Number(forkSuffix[1]) > (highestForkSuffixForRc(base, rc, { cwd }) ?? -1)
    if (rc <= highestRc && !advancesSuffix) {
      throw new Error(
        `Refusing explicit version ${version}: rc.${rc} is not above rc.${highestRc}, the highest already cut for ${base}. ` +
          `Request rc.${highestRc + 1} or higher, or use version_suffix=zyNN above the highest suffix on that RC. ` +
          `To resume the latest unpublished RC for the next patch after ${floor}, dispatch kind=rc from its source ref.`
      )
    }
  }
  return suffix ? `${version}.${suffix}` : version
}

function hasTag(tag, cwd) {
  try {
    execFileSync('git', ['show-ref', '--verify', '--quiet', `refs/tags/${tag}`], {
      cwd,
      stdio: 'ignore'
    })
    return true
  } catch (error) {
    if (error.status === 1) {
      return false
    }
    throw error
  }
}

export function planReleaseCut({
  kind,
  explicitVersion = '',
  versionSuffix = '',
  releases,
  cwd = process.cwd()
}) {
  const published = new Set(
    releases.filter((release) => release.draft !== true).map((release) => release.tag_name)
  )
  const canRecover = (tag) =>
    !published.has(tag) && isTagBuiltFromCurrentRef(`refs/tags/${tag}`, { cwd })
  const packageVersion = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).version
  let floor = latestStableDesktopReleaseTag(releases).slice(1) || '0.0.0'

  // A deleted stable release may leave its version bump on main.
  if (DESKTOP_STABLE_TAG.test(`v${packageVersion}`) && isNewer(packageVersion, floor)) {
    const packageTag = `v${packageVersion}`
    if (!explicitVersion && kind !== 'rc' && hasTag(packageTag, cwd) && canRecover(packageTag)) {
      return { recoveredTag: packageTag }
    }
    floor = packageVersion
  }

  let version
  if (explicitVersion) {
    version = explicitReleaseVersion(explicitVersion.replace(/^v/, ''), versionSuffix, floor, cwd)
  } else if (kind === 'rc') {
    const base = bump(floor, 'patch')
    const highestRc = highestRcForBase(base, { cwd })
    if (highestRc !== null) {
      const highestSuffix = highestForkSuffixForRc(base, highestRc, { cwd })
      if (highestSuffix !== null) {
        const tag = `v${base}-rc.${highestRc}.zy${String(highestSuffix).padStart(2, '0')}`
        if (hasTag(tag, cwd) && canRecover(tag)) {
          return { recoveredTag: tag }
        }
      }
    }
    if (versionSuffix) {
      validateSuffix(versionSuffix)
    }
    version = `${base}-rc.${(highestRc ?? -1) + 1}${versionSuffix ? `.${versionSuffix}` : ''}`
  } else if (Object.hasOwn(BUMP_INDEX, kind)) {
    version = bump(floor, kind)
    // An orphan from a different source cannot be recovered or overwritten.
    for (let collisions = 0; collisions < 100; collisions += 1) {
      const tag = `v${version}`
      if (!hasTag(tag, cwd)) {
        return { version }
      }
      if (published.has(tag)) {
        throw new Error(
          `Tag ${tag} already exists with a published release. Refusing to skip over a shipped version.`
        )
      }
      if (canRecover(tag)) {
        return { recoveredTag: tag }
      }
      version = bump(version, kind)
    }
  } else {
    throw new Error(`Unknown release kind: ${kind}`)
  }

  const tag = `v${version}`
  if (hasTag(tag, cwd)) {
    if (canRecover(tag)) {
      return { recoveredTag: tag }
    }
    throw new Error(
      `Tag ${tag} already exists and cannot be recovered for this ref. Refusing to re-cut it.`
    )
  }
  return { version }
}

export async function runReleaseCutPlan({
  env = process.env,
  cwd = process.cwd(),
  dryRun = false,
  fetchImpl = fetch
} = {}) {
  const releases = await fetchReleases(env.GITHUB_REPOSITORY, env.GH_TOKEN, fetchImpl)
  const plan = planReleaseCut({
    cwd,
    releases,
    kind: env.KIND,
    explicitVersion: env.EXPLICIT_VERSION,
    versionSuffix: env.VERSION_SUFFIX
  })
  const message = plan.recoveredTag
    ? `Recover unpublished tag ${plan.recoveredTag} from this source.`
    : `Next version: ${plan.version}`
  console.log(dryRun ? `Dry run: ${message}` : message)
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${dryRun ? 'Dry run: ' : ''}${message}\n`)
  }
  if (!dryRun && env.GITHUB_OUTPUT) {
    appendFileSync(
      env.GITHUB_OUTPUT,
      plan.recoveredTag ? `recovered_tag=${plan.recoveredTag}\n` : `version=${plan.version}\n`
    )
  }
  return plan
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runReleaseCutPlan({ dryRun: process.argv[2] === '--dry-run' }).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
