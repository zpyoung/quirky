import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { JournalReplacementItem } from './journal-epoch-replacement'
import { prepareLegacyTranscriptImport } from './journal-legacy-import'

// Shaped like what codex-cli 0.158 writes for app-server `thread/fork`: the fork's rollout holds a
// paginated `session_meta` whose `history_base` points into the parent's rollout, and no turns.
const PARENT = '019a1111-1111-7111-8111-111111111111'
const FORK = '019a2222-2222-7222-8222-222222222222'
const FORK_OF_FORK = '019a3333-3333-7333-8333-333333333333'
const AT = '2026-12-04T10:00:00.000Z'

let root: string
let sessions: string

const meta = (id: string, historyBase?: Record<string, unknown>) => ({
  timestamp: AT,
  type: 'session_meta',
  payload: {
    id,
    session_id: id,
    timestamp: AT,
    cwd: '/work/repo',
    history_mode: 'paginated',
    ...(historyBase ? { forked_from_id: historyBase.thread_id, history_base: historyBase } : {})
  }
})
const settingsApplied = (id: string) => ({
  timestamp: AT,
  type: 'event_msg',
  payload: { type: 'thread_settings_applied', thread_id: id, thread_settings: { model: 'gpt' } }
})
const say = (role: 'user' | 'assistant', text: string) => ({
  timestamp: AT,
  type: 'response_item',
  payload: { type: 'message', role, content: text }
})

const jsonl = (records: readonly object[]) =>
  records.map((record) => `${JSON.stringify(record)}\n`).join('')

async function writeRollout(id: string, records: readonly object[]): Promise<string> {
  const path = join(sessions, `rollout-2026-12-04T10-00-00-${id}.jsonl`)
  await writeFile(path, jsonl(records))
  return path
}

function texts(items: readonly JournalReplacementItem[]): string[] {
  return items.flatMap(({ body }) =>
    body.kind === 'message'
      ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )
}

const importFork = (id: string, filePath: string) =>
  prepareLegacyTranscriptImport({
    agent: 'codex',
    sessionId: id,
    options: { filePath, source: { providerSessionId: id, workspaceCwd: '/work/repo' } }
  })

const PARENT_RECORDS = [
  meta(PARENT),
  say('user', 'Remember ALPHA.'),
  say('assistant', 'ALPHA noted.'),
  say('user', 'Now BRAVO, after the fork point.'),
  say('assistant', 'BRAVO noted.')
]
// The fork was taken after the parent's first turn: its session_meta and first two messages.
const FORK_POINT = 3

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-codex-fork-import-'))
  sessions = join(root, 'codex-home', 'sessions', '2026', '12', '04')
  await mkdir(sessions, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe("importing a Codex fork's inherited history", () => {
  it("reads the parent's records up to the fork point, then the fork's own, leaving the parent untouched", async () => {
    const parentPath = await writeRollout(PARENT, PARENT_RECORDS)
    const parentBefore = await readFile(parentPath, 'utf8')
    const forkPath = await writeRollout(FORK, [
      meta(FORK, {
        thread_id: PARENT,
        end_ordinal_exclusive: FORK_POINT,
        end_byte_offset: Buffer.byteLength(jsonl(PARENT_RECORDS.slice(0, FORK_POINT)))
      }),
      settingsApplied(FORK)
    ])

    const prepared = await importFork(FORK, forkPath)

    expect(prepared.ok).toBe(true)
    expect(prepared.ok && texts(prepared.items)).toEqual(['Remember ALPHA.', 'ALPHA noted.'])
    expect(await readFile(parentPath, 'utf8')).toBe(parentBefore)
  })

  it('follows a fork of a fork, counting records when the recorded byte offset does not end one', async () => {
    await writeRollout(PARENT, PARENT_RECORDS)
    const forkRecords = [
      meta(FORK, {
        thread_id: PARENT,
        end_ordinal_exclusive: FORK_POINT,
        end_byte_offset: Buffer.byteLength(jsonl(PARENT_RECORDS.slice(0, FORK_POINT)))
      }),
      settingsApplied(FORK),
      say('user', 'CHARLIE, only in the fork.'),
      say('assistant', 'CHARLIE noted.')
    ]
    await writeRollout(FORK, forkRecords)
    const forkOfForkPath = await writeRollout(FORK_OF_FORK, [
      meta(FORK_OF_FORK, {
        thread_id: FORK,
        end_ordinal_exclusive: forkRecords.length,
        end_byte_offset: 1
      }),
      settingsApplied(FORK_OF_FORK)
    ])

    const prepared = await importFork(FORK_OF_FORK, forkOfForkPath)

    expect(prepared.ok && texts(prepared.items)).toEqual([
      'Remember ALPHA.',
      'ALPHA noted.',
      'CHARLIE, only in the fork.',
      'CHARLIE noted.'
    ])
  })

  it('refuses a fork whose parent rollout is gone, rather than importing a partial history', async () => {
    const forkPath = await writeRollout(FORK, [
      meta(FORK, { thread_id: PARENT, end_ordinal_exclusive: FORK_POINT }),
      settingsApplied(FORK)
    ])

    const prepared = await importFork(FORK, forkPath)

    expect(prepared).toMatchObject({
      ok: false,
      error: expect.stringContaining('forked from could not be found')
    })
  })
})
