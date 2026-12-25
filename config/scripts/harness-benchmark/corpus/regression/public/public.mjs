import assert from 'node:assert/strict'
import { test } from 'node:test'

const { truncateAiVaultListResult } = await import(
  new URL('../src/shared/ai-vault-session-depth.ts', import.meta.url).href
)

const session = (id, cwd) => ({ id, cwd, filePath: `/sessions/${id}.jsonl` })
const ids = (result) => result.sessions.map(({ id }) => id)

test('keeps every session of the workspace', () => {
  const scanned = {
    sessions: [
      session('other-1', '/other'),
      session('repo-1', '/repo'),
      session('repo-2', '/repo/app'),
      session('repo-3', '/repo/lib')
    ]
  }
  assert.deepEqual(ids(truncateAiVaultListResult(scanned, 2, ['/repo'])), [
    'other-1',
    'repo-1',
    'repo-2',
    'repo-3'
  ])
})
