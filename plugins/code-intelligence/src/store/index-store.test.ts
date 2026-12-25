import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { digestOf } from '../content-digest'
import { openIndexDb, UnsupportedIndexVersion } from './index-db'
import type { GenerationRecord, PartitionKey } from './index-generation'
import { IndexStore, MissingShard, QuotaExceeded, type Build } from './index-store'

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'code-intelligence-store-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function openStore(directory: string, quota?: number, now?: () => number): IndexStore {
  const store = new IndexStore(openIndexDb(directory), quota, now)
  onTestFinished(() => store.close())
  return store
}

const partition = (projectKey: string, workspaceId = 'worktree:w1'): PartitionKey => ({
  hostId: 'local',
  projectKey,
  workspaceId,
  view: 'saved'
})

function record(name: string, key: PartitionKey): GenerationRecord {
  const { hostId, projectKey, workspaceId } = key
  return {
    id: digestOf(name),
    contentDigest: digestOf([name]),
    source: {
      hostId,
      projectKey,
      workspaceId,
      kind: 'git',
      tree: 'working',
      headCommit: null,
      baseCommit: null,
      manifestDigest: name
    },
    within: null,
    semantics: 'syntax',
    extractorVersion: 1,
    schemaVersion: 1,
    publishedAt: 1,
    coverage: {
      complete: true,
      source: { state: 'complete', files: 1, bytes: 1, omitted: {} },
      modules: { indexed: 1, partial: 0, failed: 0 },
      unsupportedFiles: 0,
      configuration: { files: 0, unreadable: 0 },
      calls: { resolved: 0, outside: 0, ambiguous: 0, dynamic: 0, unresolved: 0 }
    }
  }
}

/** One module whose facts take about `size` bytes, since random text barely compresses. */
function moduleOf(store: IndexStore, build: Build, name: string, size = 100) {
  const body = randomBytes(size).toString('base64')
  return {
    path: 'a.ts',
    contentDigest: name,
    facts: store.save(build, 'facts', { key: name, outline: {}, body, contract: {} }),
    links: store.save(build, 'links', { key: name, recipe: name, outline: {}, body: name })
  }
}

function publish(store: IndexStore, key: PartitionKey, name: string, size?: number) {
  const build = store.begin(key)
  const outcome = store.publish(build, [moduleOf(store, build, name, size)], record(name, key))
  store.end(build)
  return outcome
}

it('lets the later of two concurrent refreshes win, whichever finishes first', () => {
  const store = openStore(temporaryDirectory())
  const key = partition('project:a')
  const older = store.begin(key)
  const newer = store.begin(key)
  const olderModule = moduleOf(store, older, 'older')
  const newerModule = moduleOf(store, newer, 'newer')
  expect(store.publish(newer, [newerModule], record('newer', key))).toBe('published')
  expect(store.publish(older, [olderModule], record('older', key))).toBe('superseded')
  const { partition: id, record: current } = store.published(key)!
  expect(current.id).toBe(digestOf('newer'))
  expect(store.modules(id, '', 10)).toEqual([newerModule])
})

it('publishes all of a generation or none of it', () => {
  const store = openStore(temporaryDirectory())
  const key = partition('project:a')
  publish(store, key, 'first')
  const before = store.published(key)!
  const rows = store.modules(before.partition, '', 10)
  const build = store.begin(key)
  const good = moduleOf(store, build, 'second')
  const missing = { ...good, path: 'b.ts', links: good.links + 1000 }
  expect(() => store.publish(build, [good, missing], record('second', key))).toThrow(MissingShard)
  expect(store.published(key)).toEqual(before)
  expect(store.modules(before.partition, '', 10)).toEqual(rows)
})

it('never answers for another project, even with a valid generation ID', () => {
  const store = openStore(temporaryDirectory())
  const key = partition('project:a')
  publish(store, key, 'first')
  const id = digestOf('first')
  expect(store.generation('local', 'project:a', id)?.record.id).toBe(id)
  expect(store.generation('local', 'project:b', id)).toBeNull()
  const build = store.begin(partition('project:b'))
  expect(store.claim(build, 'facts', 'first')).toBeNull()
  expect(store.claimByRecipe(build, 'first', () => true)).toBeNull()
})

it('finds a module by what its links mention, within one index and as long as they say so', () => {
  const store = openStore(temporaryDirectory())
  const index = (project: string, name: string, keys: string[]) => {
    const key = partition(project)
    const build = store.begin(key)
    const module = moduleOf(store, build, name)
    const shard = { key: `links ${name}`, recipe: name, outline: {}, body: name, keys }
    const links = store.save(build, 'links', shard)
    store.publish(build, [{ ...module, links }], record(name, key))
    store.end(build)
    return store.published(key)!.partition
  }
  const a = index('project:a', 'a', ['sends event saved', 'uses b.ts#save'])
  const b = index('project:b', 'b', ['sends event other'])
  expect(store.modulesWith(a, 'sends event saved', 5)).toEqual(['a.ts'])
  expect(store.modulesWith(a, 'uses b.ts#save', 5)).toEqual(['a.ts'])
  expect(store.modulesWith(b, 'sends event saved', 5)).toEqual([])
  const next = index('project:a', 'changed', ['uses b.ts#save'])
  expect(store.modulesWith(next, 'sends event saved', 5)).toEqual([])
  expect(store.modulesWith(next, 'uses b.ts#save', 5)).toEqual(['a.ts'])
})

it('evicts the least recently used index first and spares the one being built', () => {
  let time = 1
  const store = openStore(temporaryDirectory(), 9_000, () => (time += 1))
  const [a, b, c] = ['project:a', 'project:b', 'project:c'].map((key) => partition(key))
  publish(store, a!, 'a', 3000)
  publish(store, b!, 'b', 3000)
  store.published(a!)
  expect(publish(store, c!, 'c', 3000)).toBe('published')
  expect(store.published(b!)).toBeNull()
  expect(store.published(a!)?.record.id).toBe(digestOf('a'))
  expect(store.usedBytes()).toBeLessThanOrEqual(9_000)

  const build = store.begin(c!)
  expect(() => moduleOf(store, build, 'huge', 12_000)).toThrow(QuotaExceeded)
  store.end(build)
  expect(store.published(c!)?.record.id).toBe(digestOf('c'))
})

it('purges projects and workspaces that are no longer granted', () => {
  const directory = temporaryDirectory()
  const store = openStore(directory)
  publish(store, partition('project:a'), 'a')
  publish(store, partition('project:a', 'worktree:gone'), 'gone')
  publish(store, partition('project:b'), 'b')
  for (const workspaceId of ['worktree:w1', 'worktree:gone']) {
    store.contexts.save('project:a', workspaceId, JSON.stringify({ workspaceId }), 1)
    store.contexts.save(
      'project:a',
      `view ${workspaceId}`,
      `{"index":{"workspaceId":"${workspaceId}"}}`,
      1
    )
  }
  store.contexts.save('project:a', 'unknown', '{}', 1)
  store.contexts.save('project:b', 'b', '{}', 1)
  store.purge(new Map([['project:a', new Set(['worktree:w1'])]]))
  const db = new DatabaseSync(join(directory, 'code-intelligence.db'), { readOnly: true })
  onTestFinished(() => db.close())
  expect(db.prepare('SELECT DISTINCT key FROM shards').all()).toEqual([{ key: 'a' }])
  expect(db.prepare('SELECT workspace_id FROM partitions').all()).toEqual([
    { workspace_id: 'worktree:w1' }
  ])
  expect(db.prepare('SELECT id FROM review_contexts ORDER BY id').all()).toEqual([
    { id: 'unknown' },
    { id: 'view worktree:w1' },
    { id: 'worktree:w1' }
  ])
})

it('keeps the shards of a running refresh and drops abandoned ones after an hour', () => {
  let time = 0
  const store = openStore(temporaryDirectory(), undefined, () => time)
  const approval = new Map([['project:a', new Set(['worktree:w1'])]])
  const build = store.begin(partition('project:a'))
  moduleOf(store, build, 'kept')
  time += 2 * 60 * 60 * 1000
  store.purge(approval)
  expect(store.claim(build, 'facts', 'kept')).not.toBeNull()
  store.end(build)
  store.purge(approval)
  expect(store.usedBytes()).toBe(0)
})

it('never lets a refresh whose rows were purged publish into rows that came later', () => {
  const store = openStore(temporaryDirectory())
  const [withdrawn, granted] = [partition('project:a'), partition('project:b')]
  const build = store.begin(withdrawn)
  const module = moduleOf(store, build, 'withdrawn')
  store.purge(new Map([['project:b', new Set(['worktree:w1'])]]))
  const later = store.begin(granted)
  moduleOf(store, later, 'later')
  expect(store.publish(build, [module], record('withdrawn', withdrawn))).toBe('superseded')
  expect(store.published(granted)).toBeNull()
})

it('starts over when the file on disk is damaged', () => {
  const directory = temporaryDirectory()
  const file = join(directory, 'code-intelligence.db')
  writeFileSync(file, 'x'.repeat(8192))
  const store = openStore(directory)
  expect(publish(store, partition('project:a'), 'first')).toBe('published')
})

it('refuses data of a newer version and rebuilds data of an older one', () => {
  const directory = temporaryDirectory()
  const setVersion = (version: number) => {
    const db = openIndexDb(directory)
    db.exec(`PRAGMA user_version = ${version}`)
    db.close()
  }
  setVersion(99)
  expect(() => openIndexDb(directory)).toThrow(UnsupportedIndexVersion)
  const reopened = new DatabaseSync(join(directory, 'code-intelligence.db'))
  expect(reopened.prepare('PRAGMA user_version').get()).toEqual({ user_version: 99 })
  reopened.exec("INSERT INTO partitions VALUES (1, 'h', 'p', 'w', 'v', 0, 0, NULL, NULL, 0)")
  reopened.exec('PRAGMA user_version = 0')
  reopened.close()
  const db = openIndexDb(directory)
  onTestFinished(() => db.close())
  expect(db.prepare('SELECT COUNT(*) AS total FROM partitions').get()).toEqual({ total: 0 })
})
