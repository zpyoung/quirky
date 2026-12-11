import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readCodexHistoryReferenceIndex } from './codex-history-reference-index'

vi.mock('node:fs/promises', { spy: true })

const PARENT = '019a1111-1111-7111-8111-111111111111'
const FORK = '019b2222-2222-7222-8222-222222222222'
const CHILD = '019c3333-3333-7333-8333-333333333333'
const UNRELATED = '019d4444-4444-7444-8444-444444444444'
const DATE = '2026-12-04'
const AT = `${DATE}T10:00:00.000Z`
const SCOPE = { hostId: 'host-one', accountId: 'account-one', historyId: 'store-one' }
const meta = (id: string, lineage: Record<string, unknown> = {}) =>
  `${JSON.stringify({ timestamp: AT, type: 'session_meta', payload: { id, timestamp: AT, cwd: '/work/repo', ...lineage } })}\n`
const base = (id: string) => ({ thread_id: id, end_ordinal_exclusive: 3, end_byte_offset: 512 })

let root: string
let homePath: string

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'quirky-codex-references-')))
  homePath = join(root, 'first')
  await fs.mkdir(homePath)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

function rolloutPath(home: string, id: string, archived = false, compressed = false): string {
  const dir = archived
    ? join(home, 'archived_sessions')
    : join(home, 'sessions', ...DATE.split('-'))
  return join(dir, `rollout-${DATE}T10-00-00-${id}.jsonl${compressed ? '.zst' : ''}`)
}

async function writeRollout(path: string, contents: string | Buffer): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  await fs.writeFile(path, contents)
}

const index = () => readCodexHistoryReferenceIndex({ ...SCOPE, homePath })
const target = (threadId: string) => ({ ...SCOPE, threadId })

describe('Codex history reference index', () => {
  it('retains paginated fork ancestors across active, compressed and archived rollouts', async () => {
    const parentPath = rolloutPath(homePath, PARENT)
    const forkPath = rolloutPath(homePath, FORK, true, true)
    const forkHeader = meta(FORK, {
      session_id: FORK,
      history_mode: 'paginated',
      history_base: base(PARENT.toUpperCase()),
      forked_from_id: PARENT
    })
    const parentHeader = meta(PARENT, { history_mode: 'paginated' })
    const compressed = zstdCompressSync(Buffer.from(forkHeader))
    await writeRollout(parentPath, parentHeader)
    await writeRollout(forkPath, compressed)
    await writeRollout(
      rolloutPath(homePath, CHILD),
      meta(CHILD, { history_mode: 'paginated', history_base: base(FORK), forked_from_id: FORK })
    )
    const result = await index()
    expect(result.inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'references',
      descendants: new Set([FORK, CHILD])
    })
    expect(result.inspect(target(FORK))).toEqual({
      status: 'preserve',
      reason: 'references',
      descendants: new Set([CHILD])
    })
    expect(result.inspect(target(CHILD))).toEqual({ status: 'no-reference-observed' })
    expect(await fs.readFile(parentPath, 'utf8')).toBe(parentHeader)
    expect(await fs.readFile(forkPath)).toEqual(compressed)
  })

  it('keeps the scope uncertain when a fork names an unobserved physical rollout', async () => {
    await writeRollout(rolloutPath(homePath, PARENT), meta(PARENT))
    await writeRollout(
      rolloutPath(homePath, FORK),
      meta(FORK, { history_mode: 'paginated', history_base: base(CHILD) })
    )
    expect((await index()).inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'incomplete'
    })
  })

  it.each([
    ['canonical revert', `${PARENT}_${UNRELATED}`],
    ['legacy replacement name', UNRELATED]
  ])('preserves a fork of a %s that references its physical rollout', async (_fixture, name) => {
    await writeRollout(rolloutPath(homePath, PARENT, true), meta(PARENT))
    await writeRollout(
      rolloutPath(homePath, name),
      meta(PARENT, { history_mode: 'paginated', history_base: base(PARENT) })
    )
    await writeRollout(
      rolloutPath(homePath, FORK),
      meta(FORK, { history_mode: 'paginated', history_base: base(UNRELATED) })
    )
    expect((await index()).inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'references',
      descendants: new Set([FORK])
    })
  })

  it('retains old inline forks, attached threads and spawned descendants', async () => {
    const oldParent = JSON.stringify({ type: 'session_meta', session_id: PARENT })
    await writeRollout(rolloutPath(homePath, PARENT), `${oldParent}\n`)
    await writeRollout(rolloutPath(homePath, FORK), meta(FORK, { forked_from_id: PARENT }))
    await writeRollout(
      rolloutPath(homePath, CHILD, true),
      meta(CHILD, { history_mode: 'legacy', attached_thread: true, forked_from_id: FORK })
    )
    await writeRollout(
      rolloutPath(homePath, UNRELATED),
      meta(UNRELATED, { source: { subagent: { thread_spawn: { parent_thread_id: CHILD } } } })
    )
    const result = await index()
    expect(result.inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'references',
      descendants: new Set([FORK, CHILD, UNRELATED])
    })
  })

  it.each([
    { kind: 'host', otherScope: { ...SCOPE, hostId: 'host-two' } },
    { kind: 'account', otherScope: { ...SCOPE, accountId: 'account-two' } },
    { kind: 'history store', otherScope: { ...SCOPE, historyId: 'store-two' } }
  ])('keeps the same thread id separate in another $kind and folder', async ({ otherScope }) => {
    const otherHome = join(root, 'second')
    await writeRollout(rolloutPath(homePath, PARENT), meta(PARENT))
    await writeRollout(rolloutPath(otherHome, PARENT), meta(PARENT))
    await writeRollout(rolloutPath(otherHome, FORK), meta(FORK, { forked_from_id: PARENT }))
    const result = await index()
    const other = await readCodexHistoryReferenceIndex({ ...otherScope, homePath: otherHome })
    expect(result.inspect(target(PARENT))).toEqual({ status: 'no-reference-observed' })
    expect(result.inspect(target(UNRELATED))).toEqual({
      status: 'preserve',
      reason: 'thread-unobserved'
    })
    expect(result.inspect({ ...otherScope, threadId: PARENT })).toEqual({
      status: 'preserve',
      reason: 'scope-mismatch'
    })
    expect(other.inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'scope-mismatch'
    })
    expect(other.inspect({ ...otherScope, threadId: PARENT })).toEqual({
      status: 'preserve',
      reason: 'references',
      descendants: new Set([FORK])
    })
  })

  it('uses the exact canonical fixture folder instead of an alias or fallback', async () => {
    await writeRollout(rolloutPath(homePath, PARENT), meta(PARENT))
    const otherHome = join(root, 'second')
    await writeRollout(rolloutPath(otherHome, PARENT), meta(PARENT))
    await writeRollout(rolloutPath(otherHome, FORK), meta(FORK, { forked_from_id: PARENT }))
    const alias = join(root, 'alias')
    await fs.symlink(homePath, alias)

    expect((await index()).inspect(target(PARENT))).toEqual({ status: 'no-reference-observed' })
    const other = await readCodexHistoryReferenceIndex({ ...SCOPE, homePath: otherHome })
    expect(other.inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'references',
      descendants: new Set([FORK])
    })
    for (const path of [alias, join(root, 'missing')]) {
      const result = await readCodexHistoryReferenceIndex({ ...SCOPE, homePath: path })
      expect(result.inspect(target(PARENT))).toEqual({
        status: 'preserve',
        reason: 'incomplete'
      })
    }
  })

  it('preserves a thread if its physical rollout id has conflicting owners', async () => {
    await writeRollout(rolloutPath(homePath, PARENT), meta(PARENT))
    await writeRollout(rolloutPath(homePath, PARENT, true), meta(FORK))
    expect((await index()).inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'incomplete'
    })
  })

  it('preserves a known thread if the archive inventory is unavailable', async () => {
    await writeRollout(rolloutPath(homePath, PARENT), meta(PARENT))
    const archived = rolloutPath(homePath, FORK, true)
    await writeRollout(archived, meta(FORK, { forked_from_id: PARENT }))
    const archiveDirectory = dirname(archived)
    const actual = await vi.importActual<typeof fs>('node:fs/promises')
    await vi.mocked(fs.opendir).withImplementation(
      async (path, options) => {
        if (path === archiveDirectory) {
          throw Object.assign(new Error('fixture archive unavailable'), { code: 'EACCES' })
        }
        return actual.opendir(path, options)
      },
      async () => {
        expect((await index()).inspect(target(PARENT))).toEqual({
          status: 'preserve',
          reason: 'incomplete'
        })
      }
    )
    expect((await index()).inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'references',
      descendants: new Set([FORK])
    })
  })

  it.each([
    ['empty rollout', ''],
    ['unfinished header', meta(FORK).trimEnd()],
    [
      'invalid base',
      meta(FORK, { history_mode: 'paginated', history_base: { end_ordinal_exclusive: 2 } })
    ],
    ['unknown history format', meta(FORK, { history_mode: 'future' })],
    ['spawn without parent', meta(FORK, { source: { subagent: { thread_spawn: null } } })],
    ['conflicting identity', meta(FORK, { session_id: CHILD })]
  ])('preserves unrelated threads on a %s', async (_fixture, body) => {
    await writeRollout(rolloutPath(homePath, PARENT), meta(PARENT))
    await writeRollout(rolloutPath(homePath, FORK, true), body)
    expect((await index()).inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'incomplete'
    })
  })

  it('retains threads when an archived rollout cannot be decoded', async () => {
    await writeRollout(rolloutPath(homePath, PARENT), meta(PARENT))
    await writeRollout(rolloutPath(homePath, FORK, true, true), 'not a zstd frame')
    expect((await index()).inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'incomplete'
    })
  })

  it.each(['symbolic', 'hard'] as const)(
    'preserves across an unresolved %s link outside the store',
    async (kind) => {
      const parent = rolloutPath(homePath, PARENT)
      await writeRollout(parent, meta(PARENT))
      const outside = join(root, 'other-account.jsonl')
      if (kind === 'hard') {
        await fs.link(parent, outside)
      } else {
        await fs.writeFile(outside, meta(FORK, { forked_from_id: PARENT }))
        await fs.symlink(outside, rolloutPath(homePath, FORK))
      }
      expect((await index()).inspect(target(PARENT))).toEqual({
        status: 'preserve',
        reason: 'incomplete'
      })
    }
  )

  it('rejects a negative observation when a fork is published into an already walked archive', async () => {
    await fs.mkdir(join(homePath, 'archived_sessions'))
    const parentPath = rolloutPath(homePath, PARENT)
    await writeRollout(parentPath, meta(PARENT))
    const archivedFork = rolloutPath(homePath, FORK, true)
    const actual = await vi.importActual<typeof fs>('node:fs/promises')
    vi.mocked(fs.open).mockImplementationOnce(async (path, flags, mode) => {
      await writeRollout(archivedFork, meta(FORK, { forked_from_id: PARENT }))
      return actual.open(path, flags, mode)
    })
    expect((await index()).inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'changed'
    })
    expect((await index()).inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'references',
      descendants: new Set([FORK])
    })
  })

  it('rejects a negative observation when a previously read rollout changes in place', async () => {
    const first = rolloutPath(homePath, PARENT, true)
    await writeRollout(first, meta(PARENT))
    await writeRollout(rolloutPath(homePath, UNRELATED), meta(UNRELATED))
    const actual = await vi.importActual<typeof fs>('node:fs/promises')
    vi.mocked(fs.open)
      .mockImplementationOnce(actual.open)
      .mockImplementationOnce(async (path, flags, mode) => {
        await fs.appendFile(first, '{"type":"event_msg"}\n')
        return actual.open(path, flags, mode)
      })
    expect((await index()).inspect(target(PARENT))).toEqual({
      status: 'preserve',
      reason: 'changed'
    })
  })
})
