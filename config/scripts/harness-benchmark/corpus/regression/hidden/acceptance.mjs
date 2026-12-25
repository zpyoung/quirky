// hidden-check-canary: 0a4c6b8e-5d13-4c7f-b7a5-2c9e8d1f6063
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { truncateAiVaultListResult } = await import(
  new URL('../src/shared/ai-vault-session-depth.ts', import.meta.url).href
)

const session = (id, cwd) => ({ id, cwd, filePath: `/sessions/${id}.jsonl` })
const many = (prefix, cwd, count) =>
  Array.from({ length: count }, (_, index) => session(`${prefix}-${index}`, cwd))
const ids = (result) => result.sessions.map(({ id }) => id)

test('returns a scan with more workspace sessions than the depth unchanged', () => {
  const scanned = {
    sessions: [...many('other', '/other', 3), ...many('a', '/repo', 5), ...many('b', '/repo/x', 4)]
  }
  const reopened = truncateAiVaultListResult(scanned, 3, ['/repo'])
  assert.deepEqual(reopened.sessions, scanned.sessions)
  assert.deepEqual(truncateAiVaultListResult(reopened, 3, ['/repo']).sessions, scanned.sessions)
})

test('counts only sessions outside the workspace against the depth', () => {
  const scanned = {
    sessions: [
      session('repo-1', '/repo'),
      session('repo-2', '/repo'),
      session('other-1', '/other'),
      session('repo-3', '/repo/app'),
      session('other-2', '/other'),
      session('other-3', '/other')
    ]
  }
  assert.deepEqual(ids(truncateAiVaultListResult(scanned, 2, ['/repo'])), [
    'repo-1',
    'repo-2',
    'other-1',
    'repo-3',
    'other-2'
  ])
})
