import assert from 'node:assert/strict'
import { test } from 'node:test'

const { DOCUMENTED_LIMITS, pulseDelayMs } = await import(
  new URL('../src/documented-limits.ts', import.meta.url).href
)

test('states every limit as a whole number', () => {
  for (const [name, value] of Object.entries(DOCUMENTED_LIMITS)) {
    assert.ok(Number.isSafeInteger(value) && value > 0, `${name} is not filled in`)
  }
})

test('resynchronizes a watcher every 15 minutes', () => {
  assert.equal(DOCUMENTED_LIMITS.watcherFullResyncMs, 900_000)
})

test('paces a watcher that has checks in flight', () => {
  assert.equal(pulseDelayMs('rapid'), 15_000)
})
