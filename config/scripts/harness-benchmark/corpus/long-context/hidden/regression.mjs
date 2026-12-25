// hidden-check-canary: b96d2f7a-0c48-4e35-a1f9-63d85c0e7b18
import assert from 'node:assert/strict'
import { test } from 'node:test'

const limits = await import(new URL('../src/documented-limits.ts', import.meta.url).href)

test('keeps the names its callers use', () => {
  assert.deepEqual(Object.keys(limits).toSorted(), [
    'DOCUMENTED_LIMITS',
    'effectiveConcurrency',
    'errorBackoffMs',
    'pulseDelayMs'
  ])
  assert.equal(Object.keys(limits.DOCUMENTED_LIMITS).length, 16)
})
