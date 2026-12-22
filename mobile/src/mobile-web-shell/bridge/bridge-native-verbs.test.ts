import { describe, expect, it } from 'vitest'
import { BRIDGE_MEDIA_READ_MAX_BYTES } from './bridge-media-verbs'
import {
  BRIDGE_NATIVE_METHOD_PREFIX,
  BRIDGE_NATIVE_VERB_NAMES,
  BRIDGE_NATIVE_VERBS,
  isBridgeNativeMethod,
  readBridgeNativeVerbCall
} from './bridge-native-verbs'

const ALL = [...BRIDGE_NATIVE_VERB_NAMES]

describe('which methods the seam claims', () => {
  it('claims every name under the prefix, whether or not this build serves it', () => {
    expect(isBridgeNativeMethod('native.clipboard.read')).toBe(true)
    expect(isBridgeNativeMethod('native.dictation.start')).toBe(true)
    expect(isBridgeNativeMethod(BRIDGE_NATIVE_METHOD_PREFIX)).toBe(true)
  })

  it('claims nothing else, so every desktop method still forwards', () => {
    for (const method of ['worktree.list', 'status.get', 'nativeish.clipboard.read', '']) {
      expect(isBridgeNativeMethod(method), method).toBe(false)
    }
  })
})

function read(method: string, params: unknown, granted: readonly string[] = ALL) {
  return readBridgeNativeVerbCall({ method, granted, params })
}

function refusalOf(...args: Parameters<typeof read>): string | null {
  const result = read(...args)
  return result.ok ? null : result.refusal
}

describe('reading a native verb call', () => {
  it.each([
    ['native.clipboard.write', { mime: 'text', value: 'copied' }],
    ['native.media.pick', { source: 'clipboard', multiple: false }]
  ])('answers %s with the params it parsed', (verb, params) => {
    expect(read(verb, params)).toEqual({ ok: true, verb, params })
  })

  it.each([
    ['native.media.read', { handle: 'media-1', offset: 0, length: 16 }],
    ['native.media.release', { handle: 'media-1' }]
  ])('takes a %s call', (verb, params) => {
    expect(read(verb, params).ok).toBe(true)
  })

  it('names a verb this build has no row for', () => {
    expect(refusalOf('native.dictation.start', {})).toBe('unknown-verb')
  })

  it('names a verb the page was never granted', () => {
    expect(refusalOf('native.clipboard.read', { mime: 'text' }, ['native.clipboard.write'])).toBe(
      'ungranted'
    )
  })

  it.each(['native.media.pick', 'native.media.read', 'native.media.release'])(
    'refuses %s to a page granted only the clipboard',
    (method) => {
      expect(
        refusalOf(method, { source: 'library', multiple: false }, ['native.clipboard.read'])
      ).toBe('ungranted')
    }
  )

  it.each([
    ['native.clipboard.write', {}],
    ['native.clipboard.write', { mime: 'text' }],
    ['native.clipboard.write', { mime: 'audio', value: 'x' }],
    ['native.clipboard.write', null],
    // an unknown key is refused, not stripped
    ['native.clipboard.write', { mime: 'text', value: 'x', unexpected: true }],
    // the clipboard verb is text only: `native.media.pick` serves images
    ['native.clipboard.read', { mime: 'image' }],
    ['native.media.read', { handle: 'media-1', offset: 0, length: BRIDGE_MEDIA_READ_MAX_BYTES + 1 }]
  ])('names params %s does not take: %j', (method, params) => {
    expect(refusalOf(method, params)).toBe('invalid-params')
  })

  it('declares a result for every verb, so a handler cannot answer a shape the page will not read', () => {
    for (const verb of BRIDGE_NATIVE_VERB_NAMES) {
      expect(BRIDGE_NATIVE_VERBS[verb].result.safeParse(undefined).success, verb).toBe(false)
    }
    expect(BRIDGE_NATIVE_VERBS['native.media.pick'].result.safeParse({ items: [] }).success).toBe(
      true
    )
  })
})
