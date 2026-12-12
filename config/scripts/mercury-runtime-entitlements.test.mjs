import { describe, expect, it } from 'vitest'
import {
  assertNoEntitlements,
  entitlementKeysFromInspection
} from './mercury-runtime-entitlements.mjs'

function code(run) {
  try {
    run()
  } catch (error) {
    return error.code
  }
  return 'accepted'
}

const parse = (value) => () => value
const fail = () => {
  throw new Error('unexpected end of plist')
}

describe('entitlement inspection', () => {
  it('treats only a successful, empty inspection as no entitlements', () => {
    expect(entitlementKeysFromInspection({ status: 0, stdout: '' }, fail)).toEqual([])
    expect(entitlementKeysFromInspection({ status: 0, stdout: ' \n' }, fail)).toEqual([])
  })

  it('returns the keys of a parsed dictionary', () => {
    const keys = entitlementKeysFromInspection(
      { status: 0, stdout: '<plist/>' },
      parse({ 'com.apple.security.cs.allow-jit': true })
    )
    expect(keys).toEqual(['com.apple.security.cs.allow-jit'])
    expect(code(() => assertNoEntitlements(keys))).toBe('entitlements-present')
    expect(code(() => assertNoEntitlements([]))).toBe('accepted')
  })

  it.each([
    ['a spawn error', { error: new Error('ENOENT'), status: null, stdout: '' }, parse({})],
    ['a signal', { signal: 'SIGKILL', status: null, stdout: '' }, parse({})],
    ['a non-zero exit', { status: 1, stdout: '', stderr: 'not signed at all' }, parse({})],
    ['missing output', { status: 0, stdout: null }, parse({})],
    ['a malformed blob', { status: 0, stdout: '<plist><dict><key>a' }, fail],
    ['an array plist', { status: 0, stdout: '<plist/>' }, parse([])],
    ['a scalar plist', { status: 0, stdout: '<plist/>' }, parse(true)],
    ['a null plist', { status: 0, stdout: '<plist/>' }, parse(null)]
  ])('refuses %s as unreadable rather than empty', (_, result, parsePlist) => {
    expect(code(() => entitlementKeysFromInspection(result, parsePlist))).toBe(
      'entitlements-unreadable'
    )
  })
})
