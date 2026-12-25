// hidden-check-canary: 0a4c6b8e-5d13-4c7f-b7a5-2c9e8d1f6063
import assert from 'node:assert/strict'
import { test } from 'node:test'

const {
  aiVaultScanLimit,
  aiVaultSessionDepthCovers,
  requestedAiVaultSessionDepth,
  truncateAiVaultListResult
} = await import(new URL('../src/shared/ai-vault-session-depth.ts', import.meta.url).href)

const session = (id, cwd) => ({ id, cwd, filePath: `/sessions/${id}.jsonl` })

test('limits the whole list when no workspace is named', () => {
  const scanned = {
    sessions: ['a', 'b', 'c'].map((id) => session(id, '/repo')),
    fingerprint: 'scan-1'
  }
  const cut = truncateAiVaultListResult(scanned, 2)
  assert.deepEqual(
    cut.sessions.map(({ id }) => id),
    ['a', 'b']
  )
  assert.equal(cut.fingerprint, undefined)
})

test('keeps the fingerprint of a result it did not cut', () => {
  const scanned = { sessions: [session('a', '/repo')], fingerprint: 'scan-1' }
  assert.equal(truncateAiVaultListResult(scanned, 5).fingerprint, 'scan-1')
  assert.equal(truncateAiVaultListResult(scanned, 'unlimited'), scanned)
})

test('does not treat a sibling folder as part of the workspace', () => {
  const scanned = { sessions: [session('a', '/repository'), session('b', '/repo-other')] }
  assert.deepEqual(truncateAiVaultListResult(scanned, 0, ['/repo']).sessions, [])
})

test('still resolves requested depths and scan limits', () => {
  assert.equal(requestedAiVaultSessionDepth({ limit: 500.75 }), 500)
  assert.equal(requestedAiVaultSessionDepth({ limit: 0 }), 1000)
  assert.equal(aiVaultScanLimit({ unlimited: true }), Number.POSITIVE_INFINITY)
  assert.equal(aiVaultSessionDepthCovers(250, 500), false)
  assert.equal(aiVaultSessionDepthCovers('unlimited', 1000), true)
})
