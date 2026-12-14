/**
 * Fail-closed reading of a code signature's entitlements. Only a successful inspection with no
 * output counts as "no entitlements"; a failed, signalled or unparseable inspection throws
 * entitlements-unreadable, and a parsed blob must be a plist dictionary.
 */
import { check } from './mercury-runtime-artifact.mjs'

function inspectionProblem(result) {
  if (result.error) {
    return `could not run: ${result.error.message}`
  }
  if (result.signal) {
    return `killed by ${result.signal}`
  }
  if (result.status !== 0) {
    return `exited ${result.status}: ${String(result.stderr ?? '').trim()}`
  }
  if (typeof result.stdout !== 'string') {
    return 'produced no readable output'
  }
  return null
}

/**
 * Returns the entitlement keys from a `codesign -d --entitlements - --xml` result (spawnSync shape).
 * `parsePlist` converts non-empty XML to a JS value and throws when it is not a valid plist.
 */
export function entitlementKeysFromInspection(result, parsePlist) {
  const problem = inspectionProblem(result)
  check(problem === null, 'entitlements-unreadable', `entitlement inspection ${problem}`)
  const xml = result.stdout.trim()
  if (xml === '') {
    return []
  }
  let parsed
  try {
    parsed = parsePlist(xml)
  } catch (error) {
    check(false, 'entitlements-unreadable', `entitlements are not a valid plist: ${error.message}`)
  }
  check(
    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed),
    'entitlements-unreadable',
    'entitlements are not a plist dictionary'
  )
  return Object.keys(parsed)
}

/** Throws entitlements-present for any entitlement: the managed runtime is signed with none. */
export function assertNoEntitlements(keys) {
  check(
    keys.length === 0,
    'entitlements-present',
    `the managed runtime must carry no entitlements; found ${keys.join(', ')}`
  )
}
