import {
  access,
  appendFile,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { linkCodexChatAccountHistory } from './codex-chat-account-history'

const thread = 'c0123456-1234-4123-8345-012345678abc'
const rollout = `sessions/2026/12/10/rollout-2026-12-10T00-00-01-${thread}.jsonl`
let root: string
let from: string
let to: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'chat-account-history-'))
  from = join(root, 'from')
  to = join(root, 'to')
  await mkdir(dirname(join(from, rollout)), { recursive: true })
  await mkdir(to)
  await writeFile(join(from, rollout), 'before\n')
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('links only the requested rollout and preserves replies when selecting the previous account again', async () => {
  await writeFile(join(from, 'auth.json'), 'source account')
  await writeFile(join(to, 'auth.json'), 'target account')
  await linkCodexChatAccountHistory(thread, from, to)
  await appendFile(join(to, rollout), 'after\n')
  await linkCodexChatAccountHistory(thread, to, from)
  expect(await readFile(join(from, rollout), 'utf8')).toBe('before\nafter\n')
  expect(await readFile(join(to, 'auth.json'), 'utf8')).toBe('target account')
})

it('refuses a conflicting rollout instead of overwriting or diverging history', async () => {
  await mkdir(dirname(join(to, rollout)), { recursive: true })
  await writeFile(join(to, rollout), 'some other conversation')
  await expect(linkCodexChatAccountHistory(thread, from, to)).rejects.toMatchObject({
    reason: 'historyInOtherAccount'
  })
  expect(await readFile(join(to, rollout), 'utf8')).toBe('some other conversation')
  expect(await readFile(join(from, rollout), 'utf8')).toBe('before\n')
})

it('refuses a transcript or destination reached through a symlink outside its account', async () => {
  const outside = join(root, 'outside')
  await mkdir(outside)
  await symlink(outside, join(to, 'sessions'))
  await expect(linkCodexChatAccountHistory(thread, from, to)).rejects.toMatchObject({
    reason: 'historyInOtherAccount'
  })
  await expect(readFile(join(outside, rollout.slice('sessions/'.length)))).rejects.toMatchObject({
    code: 'ENOENT'
  })
  await rm(join(to, 'sessions'))
  const original = join(from, rollout)
  await rm(original)
  const foreign = join(outside, 'foreign.jsonl')
  await writeFile(foreign, 'not this account’s history')
  await symlink(foreign, original)
  await expect(linkCodexChatAccountHistory(thread, from, to)).rejects.toMatchObject({
    reason: 'historyInOtherAccount'
  })
  await expect(readFile(join(to, rollout))).rejects.toMatchObject({ code: 'ENOENT' })
})

describe('a thread that inherits its history from the one it was forked from', () => {
  const parent = '019a1111-1111-7111-8111-111111111111'
  const grandparent = '019a2222-2222-7222-8222-222222222222'
  const parentRollout = `sessions/2026/12/04/rollout-2026-12-04T10-00-00-${parent}.jsonl`
  const grandparentRollout = `sessions/2026/12/03/rollout-2026-12-03T10-00-00-${grandparent}.jsonl`
  const archivedParentRollout = parentRollout.replace(/^sessions\/.*\//, 'archived_sessions/')

  const meta = (id: string, inheritsFrom?: string) =>
    `${JSON.stringify({
      type: 'session_meta',
      payload: {
        id,
        ...(inheritsFrom
          ? { history_base: { thread_id: inheritsFrom, end_ordinal_exclusive: 1 } }
          : {})
      }
    })}\n`

  async function write(home: string, path: string, content: string): Promise<void> {
    await mkdir(dirname(join(home, path)), { recursive: true })
    await writeFile(join(home, path), content)
  }

  beforeEach(() => write(from, rollout, meta(thread, parent)))

  it('links every rollout a fork of a fork inherits from', async () => {
    await write(from, parentRollout, meta(parent, grandparent))
    await write(from, grandparentRollout, meta(grandparent))
    await linkCodexChatAccountHistory(thread, from, to)
    expect(await readFile(join(to, rollout), 'utf8')).toBe(meta(thread, parent))
    expect(await readFile(join(to, parentRollout), 'utf8')).toBe(meta(parent, grandparent))
    expect(await readFile(join(to, grandparentRollout), 'utf8')).toBe(meta(grandparent))
  })

  it('refuses the move, leaving no fork behind, when the parent rollout is in neither account', async () => {
    await expect(linkCodexChatAccountHistory(thread, from, to)).rejects.toMatchObject({
      reason: 'historyInOtherAccount'
    })
    await expect(access(join(to, rollout))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses the move when the selected account holds a different copy of the parent', async () => {
    await write(from, parentRollout, meta(parent))
    await write(to, parentRollout, `${meta(parent)}diverged\n`)
    await expect(linkCodexChatAccountHistory(thread, from, to)).rejects.toMatchObject({
      reason: 'historyInOtherAccount'
    })
    await expect(access(join(to, rollout))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('returns a fork to the account that still holds its parent', async () => {
    await write(to, parentRollout, meta(parent))
    await linkCodexChatAccountHistory(thread, from, to)
    expect(await readFile(join(to, rollout), 'utf8')).toBe(meta(thread, parent))
  })

  it('links an archived parent, and accepts one already linked before it was archived', async () => {
    await write(from, archivedParentRollout, meta(parent))
    await linkCodexChatAccountHistory(thread, from, to)
    expect(await readFile(join(to, archivedParentRollout), 'utf8')).toBe(meta(parent))

    const bridged = join(root, 'bridged')
    await mkdir(dirname(join(bridged, parentRollout)), { recursive: true })
    await link(join(from, archivedParentRollout), join(bridged, parentRollout))
    await linkCodexChatAccountHistory(thread, from, bridged)
    expect(await readFile(join(bridged, rollout), 'utf8')).toBe(meta(thread, parent))
    await expect(access(join(bridged, archivedParentRollout))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })
})
