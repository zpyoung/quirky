import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { parseOpenCodeSessionFile } from './session-scanner-opencode-parser'
import { parseOpenCodeSqliteSession } from './session-scanner-opencode-sqlite'
import { writeOpenCodeSqliteDatabase } from './session-scanner-opencode-sqlite-fixture'

// The session list must show the same total as Stats & Usage, which counts both cache buckets.
const TOKENS = {
  tokens_input: 100,
  tokens_output: 50,
  tokens_reasoning: 7,
  tokens_cache_read: 10_000,
  tokens_cache_write: 2_000
}
const NO_CACHE = { ...TOKENS, tokens_cache_read: 0, tokens_cache_write: 0 }

test.each([
  { name: 'cache read and write', tokens: TOKENS, alter: [], expected: 12_157 },
  { name: 'no cache tokens', tokens: NO_CACHE, alter: [], expected: 157 },
  {
    name: 'a schema without cache columns',
    tokens: NO_CACHE,
    alter: [
      'ALTER TABLE session DROP COLUMN tokens_cache_read',
      'ALTER TABLE session DROP COLUMN tokens_cache_write'
    ],
    expected: 157
  },
  {
    name: 'a schema that has cache read but no cache write',
    tokens: TOKENS,
    alter: ['ALTER TABLE session DROP COLUMN tokens_cache_write'],
    expected: 10_157
  }
])('opencode session total counts cache tokens: $name', async ({ tokens, alter, expected }) => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-tokens-'))
  try {
    const dbPath = join(dir, 'opencode.db')
    writeOpenCodeSqliteDatabase(dbPath, [
      { id: 'ses_1', tokens, turns: [{ role: 'user', parts: ['hi'] }] }
    ])
    const db = new SyncDatabase(dbPath)
    for (const statement of alter) {
      db.exec(statement)
    }
    db.close()

    const session = await parseOpenCodeSqliteSession({
      dbPath,
      sessionId: 'ses_1',
      platform: 'darwin'
    })
    expect(session?.totalTokens).toBe(expected)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('counts the nested cache read and write tokens of each OpenCode message', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-opencode-json-tokens-'))
  const time = 1784109600000
  try {
    const path = join(root, 'session', 'project', 'ses_tokens.json')
    await mkdir(join(root, 'session', 'project'), { recursive: true })
    await mkdir(join(root, 'message', 'ses_tokens'), { recursive: true })
    await writeFile(
      path,
      JSON.stringify({ id: 'ses_tokens', directory: root, time: { created: time } })
    )
    const tokenSets = [
      { input: 100, output: 50, reasoning: 7, cache: { read: 10_000, write: 2_000 } },
      { input: 100, output: 50, reasoning: 7, cache: { read: 0, write: 0 } },
      { input: 100, output: 50 }
    ]
    for (const [index, tokens] of tokenSets.entries()) {
      await writeFile(
        join(root, 'message', 'ses_tokens', `msg_${index}.json`),
        JSON.stringify({
          id: `msg_${index}`,
          role: 'assistant',
          time: { created: time + index },
          tokens
        })
      )
    }
    const session = await parseOpenCodeSessionFile({
      path,
      mtimeMs: time,
      modifiedAt: '2026-07-15T10:00:00.000Z'
    })
    expect(session?.totalTokens).toBe(12_157 + 157 + 150)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
