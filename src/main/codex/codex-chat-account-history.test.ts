import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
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
