import { expect, it } from 'vitest'
import {
  trajectoryFileFingerprint,
  trajectoryFingerprint,
  trajectoryInputFingerprint
} from '../packages/plugin-sdk/trajectory-fingerprint'

const KEY = 'a-project-key'

it('prints equal inputs alike whatever the order of their keys, and others apart', () => {
  const input = { path: 'a.txt', edits: [{ from: 'x', to: 'y' }] }
  const reordered = { edits: [{ to: 'y', from: 'x' }], path: 'a.txt' }
  const print = trajectoryInputFingerprint(KEY, input)
  expect(print).toMatch(/^[0-9a-f]{64}$/)
  expect(trajectoryInputFingerprint(KEY, reordered)).toBe(print)
  expect(trajectoryInputFingerprint(KEY, { ...input, path: 'b.txt' })).not.toBe(print)
  expect(trajectoryInputFingerprint(KEY, ['ab', 'c'])).not.toBe(
    trajectoryInputFingerprint(KEY, ['a', 'bc'])
  )
})

it('prints an input that leaves a field undefined like one without it, as effect receipts do', () => {
  expect(trajectoryInputFingerprint(KEY, { path: 'a.txt', edits: undefined })).toBe(
    trajectoryInputFingerprint(KEY, { path: 'a.txt' })
  )
  expect(trajectoryInputFingerprint(KEY, { run: () => {} })).toEqual({ unknown: 'input_not_json' })
})

it('can’t be matched under another key, or with another use of the same value', () => {
  const print = trajectoryFingerprint(KEY, 'call', 'value')
  expect(trajectoryFingerprint('another-key', 'call', 'value')).not.toBe(print)
  expect(trajectoryFingerprint(KEY, 'event', 'value')).not.toBe(print)
})

it('prints a file by its place in the project, however its path was written', () => {
  const print = trajectoryFileFingerprint(KEY, '/work/one', 'src/a.ts')
  expect(trajectoryFileFingerprint(KEY, '/work/one', './lib/../src/a.ts')).toBe(print)
  expect(trajectoryFileFingerprint(KEY, '/work/two', '/work/two/src/a.ts')).toBe(print)
  expect(trajectoryFileFingerprint(KEY, '/work/one', '/work/two/src/a.ts')).not.toBe(print)
  expect(trajectoryFileFingerprint(KEY, '/work/one', '../a.ts')).not.toBe(
    trajectoryFileFingerprint(KEY, '/home/one', '../a.ts')
  )
})

it('gives up on an input too large or too deep to read at once', () => {
  const tooLarge = { unknown: 'input_too_large' }
  const cyclic: { self?: object } = {}
  cyclic.self = cyclic
  expect(trajectoryInputFingerprint(KEY, { text: 'x'.repeat(300_000) })).toEqual(tooLarge)
  expect(trajectoryInputFingerprint(KEY, Array(300_000).fill(0))).toEqual(tooLarge)
  expect(trajectoryInputFingerprint(KEY, cyclic)).toEqual(tooLarge)
  expect(trajectoryInputFingerprint(KEY, undefined)).toEqual({ unknown: 'not_reported' })
})
