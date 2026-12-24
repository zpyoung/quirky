import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { SAMPLE_WORKSPACE } from '../fixtures/sample-workspace'
import { sourceHost } from '../fixtures/source-host'
import { openIndexDb } from '../store/index-db'
import type { GenerationRecord } from '../store/index-generation'
import { IndexStore } from '../store/index-store'
import type { IndexContext } from './index-context'
import type { IndexRequest } from './index-request'
import { RefreshSessions } from './refresh-sessions'

const REQUEST: IndexRequest = {
  projectKey: 'project:p1',
  workspaceId: 'worktree:w1',
  tree: 'working',
  overlays: []
}

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'code-intelligence-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function indexAt(directory = temporaryDirectory(), quota?: number, sliceMs?: number) {
  const store = new IndexStore(openIndexDb(directory), quota)
  onTestFinished(() => store.close())
  return { directory, store, sessions: new RefreshSessions(store, sliceMs) }
}

type Host = ReturnType<typeof sourceHost>
type Index = ReturnType<typeof indexAt>

async function refresh(host: Host, index: Index, request = REQUEST, operationId = 'refresh-1') {
  const result = await index.sessions.advance(host.context(index.directory), request, operationId)
  if (result.status !== 'ready') {
    throw new Error(JSON.stringify(result))
  }
  return result
}

/** Everything a reader can get out of an index. */
function contents(
  { store }: Index,
  { id, publishedAt: _publishedAt, ...record }: GenerationRecord
) {
  const found = store.generation('local', REQUEST.projectKey, id)
  if (!found) {
    throw new Error('no such generation')
  }
  return {
    id,
    record,
    modules: store.modules(found.partition, '', 1000).map((module) => ({
      path: module.path,
      contentDigest: module.contentDigest,
      facts: store.body(module.facts),
      contract: store.contract(module.facts),
      links: store.body(module.links)
    }))
  }
}

async function cleanContents(host: Host, request = REQUEST) {
  const clean = indexAt()
  return contents(clean, (await refresh(host, clean, request)).generation)
}

const { 'src/format.ts': FORMAT, 'src/store.ts': STORE } = SAMPLE_WORKSPACE

const CHANGES: {
  name: string
  change: (disk: Host['state']['disk']) => void
  filesParsed: number
  modulesLinked: number
}[] = [
  {
    name: 'an added file that an import was waiting for',
    change: (disk) => disk.set('src/extra.ts', 'export const extra = (text: string) => text'),
    filesParsed: 1,
    modulesLinked: 2
  },
  {
    name: 'a deleted file behind a star export',
    change: (disk) => disk.delete('src/format.ts'),
    filesParsed: 0,
    modulesLinked: 2
  },
  {
    name: 'a renamed file',
    change: (disk) => {
      disk.delete('src/format.ts')
      disk.set('src/layout.ts', FORMAT)
      disk.set('src/index.ts', "export { load } from './store'\nexport * from './layout'\n")
    },
    filesParsed: 1,
    modulesLinked: 3
  },
  {
    name: 'an edited path alias',
    change: (disk) =>
      disk.set(
        'tsconfig.json',
        '{ "compilerOptions": { "paths": { "@app/*": ["./src/alias/*"] } } }'
      ),
    filesParsed: 0,
    modulesLinked: 1
  },
  {
    name: 'a changed signature',
    change: (disk) => disk.set('src/store.ts', STORE.replace('id: string', 'id: string, by: Date')),
    filesParsed: 1,
    modulesLinked: 3
  },
  {
    name: 'an edit inside a private function',
    change: (disk) => disk.set('src/store.ts', STORE.replace("'utf8'", "'latin1'")),
    filesParsed: 1,
    modulesLinked: 1
  },
  {
    name: 'a configuration change that names the same files',
    change: (disk) =>
      disk.set(
        'tsconfig.json',
        '{ "compilerOptions": { "strict": true, "paths": { "@app/*": ["src/*"] } } }'
      ),
    filesParsed: 0,
    modulesLinked: 0
  }
]

it.each(CHANGES)('matches a clean build after $name', async (one) => {
  const host = sourceHost(SAMPLE_WORKSPACE)
  const index = indexAt()
  const first = await refresh(host, index)
  expect(first.stats).toMatchObject({ filesParsed: 6, modulesLinked: 6 })
  one.change(host.state.disk)
  const { generation, stats, unchanged } = await refresh(host, index, REQUEST, 'refresh-2')
  expect({ ...stats, unchanged }).toMatchObject({
    filesParsed: one.filesParsed,
    modulesLinked: one.modulesLinked,
    unchanged: false
  })
  expect(generation.id).not.toBe(first.generation.id)
  expect(contents(index, generation)).toEqual(await cleanContents(host))
  expect(index.store.generation('local', REQUEST.projectKey, first.generation.id)).toBeNull()
  expect(host.state.pinned.size).toBe(0)
})

it('reads only the edited file again, and nothing when nothing changed', async () => {
  const host = sourceHost(SAMPLE_WORKSPACE, { pageBytes: 7 })
  const index = indexAt()
  const first = await refresh(host, index)
  host.state.reads.length = 0
  const again = await refresh(host, index, REQUEST, 'refresh-2')
  expect([again.unchanged, again.generation]).toEqual([true, first.generation])
  expect(new Set(host.state.reads)).toEqual(new Set(['tsconfig.json']))
  host.state.disk.set('src/store.ts', STORE.replace("'utf8'", "'latin1'"))
  host.state.reads.length = 0
  await refresh(host, index, REQUEST, 'refresh-3')
  expect(new Set(host.state.reads)).toEqual(new Set(['tsconfig.json', 'src/store.ts']))
})

it('counts what it covered and stores no source text', async () => {
  const host = sourceHost({ ...SAMPLE_WORKSPACE, 'src/broken.ts': 'export function (' })
  const index = indexAt()
  const { generation } = await refresh(host, index)
  expect(generation).toMatchObject({
    semantics: 'syntax',
    coverage: {
      complete: false,
      modules: { indexed: 6, partial: 0, failed: 1 },
      unsupportedFiles: 2,
      configuration: { files: 1, unreadable: 0 },
      calls: { resolved: 4, outside: 3, ambiguous: 0, dynamic: 2, unresolved: 1 }
    }
  })
  expect(JSON.stringify(contents(index, generation))).not.toContain('private-literal')
})

it('continues over several commands and gives way to another operation', async () => {
  const host = sourceHost(SAMPLE_WORKSPACE)
  const index = indexAt(undefined, undefined, 0)
  const context = host.context(index.directory)
  expect(await index.sessions.advance(context, REQUEST, 'operation-a')).toMatchObject({
    status: 'building',
    operationId: 'operation-a'
  })
  const other: IndexRequest = { ...REQUEST, within: 'src' }
  expect(await index.sessions.advance(context, REQUEST, 'operation-b')).toMatchObject({
    status: 'building',
    operationId: 'operation-b'
  })
  expect(await index.sessions.advance(context, other, 'operation-b')).toMatchObject({
    status: 'building'
  })
  expect(host.state.pinned.size).toBe(2)
  let steps = 0
  let result = await index.sessions.advance(context, REQUEST, 'operation-b')
  while (result.status === 'building') {
    steps += 1
    result = await index.sessions.advance(context, REQUEST, 'operation-b')
  }
  expect(steps).toBeGreaterThan(0)
  expect(result.status === 'ready' && contents(index, result.generation)).toEqual(
    await cleanContents(host)
  )
  expect(await index.sessions.cancel(context, REQUEST.projectKey, 'operation-b')).toEqual({
    cancelled: true
  })
  expect(host.state.pinned.size).toBe(0)
})

it('refuses a second refresh of the same view while one is running', async () => {
  const host = sourceHost(SAMPLE_WORKSPACE)
  const index = indexAt()
  const context = host.context(index.directory)
  const [first, second] = await Promise.all([
    index.sessions.advance(context, REQUEST, 'operation-a'),
    index.sessions.advance(context, REQUEST, 'operation-b')
  ])
  expect(first.status).toBe('ready')
  expect(second).toEqual({ status: 'unavailable', reason: 'refresh_in_progress' })
})

it('publishes nothing after a cancel and never calls the older index current', async () => {
  const host = sourceHost(SAMPLE_WORKSPACE)
  const index = indexAt()
  const context = host.context(index.directory)
  const first = await refresh(host, index)
  expect(await index.sessions.status(context, REQUEST)).toMatchObject({ status: 'current' })
  host.state.disk.set('src/store.ts', STORE.replace('id: string', 'id: number'))
  host.state.beforeRead = async (path) => {
    if (path === 'src/store.ts') {
      await index.sessions.cancel(context, REQUEST.projectKey, 'operation-a')
    }
  }
  expect(await index.sessions.advance(context, REQUEST, 'operation-a')).toEqual({
    status: 'cancelled'
  })
  host.state.beforeRead = null
  expect(await index.sessions.status(context, REQUEST)).toMatchObject({
    status: 'outdated',
    generation: { id: first.generation.id }
  })
  expect(host.state.pinned.size).toBe(0)
  const { generation } = await refresh(host, index, REQUEST, 'refresh-2')
  expect(contents(index, generation)).toEqual(await cleanContents(host))
})

it('stops when a file changes during the refresh', async () => {
  const host = sourceHost(SAMPLE_WORKSPACE)
  const index = indexAt()
  const context = host.context(index.directory)
  host.state.beforeRead = (path) => {
    if (path === 'src/alias/index.ts') {
      host.state.disk.set('src/store.ts', 'export const load = 1')
    }
  }
  expect(await index.sessions.advance(context, REQUEST, 'operation-a')).toEqual({
    status: 'unavailable',
    reason: 'source_changed'
  })
  expect(await index.sessions.status(context, REQUEST)).toEqual({ status: 'absent' })
  expect(host.state.pinned.size).toBe(0)
})

it('publishes nothing once the grant is gone', async () => {
  const host = sourceHost(SAMPLE_WORKSPACE)
  const index = indexAt()
  host.state.beforeRead = (path) => {
    host.state.granted = path !== 'src/store.ts'
  }
  await expect(refresh(host, index)).rejects.toThrow('scope_denied')
  host.state.beforeRead = null
  host.state.granted = true
  expect(await index.sessions.status(host.context(index.directory), REQUEST)).toEqual({
    status: 'absent'
  })
})

it.each(['facts', 'links'])('rebuilds a damaged %s shard instead of serving it', async (kind) => {
  const host = sourceHost(SAMPLE_WORKSPACE)
  const index = indexAt()
  const first = await refresh(host, index)
  const found = index.store.generation('local', REQUEST.projectKey, first.generation.id)!
  const damaged = index.store.module(found.partition, 'src/main.ts')!
  const id = kind === 'facts' ? damaged.facts : damaged.links
  const db = new DatabaseSync(join(index.directory, 'code-intelligence.db'))
  db.prepare("UPDATE shards SET body = x'00' WHERE id = ?").run(id)
  db.close()
  expect(index.store.body(id)).toBeNull()
  expect(index.store.generation('local', REQUEST.projectKey, first.generation.id)).toBeNull()
  const { generation, stats } = await refresh(host, index, REQUEST, 'refresh-2')
  expect(stats).toMatchObject({
    filesParsed: kind === 'facts' ? 1 : 0,
    modulesLinked: kind === 'links' ? 1 : 0
  })
  expect(contents(index, generation)).toEqual(await cleanContents(host))
})

it('keeps the last index when the quota leaves no room for the next', async () => {
  const host = sourceHost(SAMPLE_WORKSPACE)
  const index = indexAt()
  const first = await refresh(host, index)
  const small = indexAt(index.directory, index.store.usedBytes() + 10)
  const context = host.context(index.directory)
  host.state.disk.set('src/store.ts', STORE.replace('id: string', 'id: number'))
  expect(await small.sessions.advance(context, REQUEST, 'operation-a')).toEqual({
    status: 'unavailable',
    reason: 'quota_exceeded'
  })
  expect(await small.sessions.status(context, REQUEST)).toMatchObject({
    status: 'outdated',
    generation: { id: first.generation.id }
  })
  expect(contents(small, first.generation).modules).toHaveLength(6)
  expect(host.state.pinned.size).toBe(0)
})

it('indexes one folder with the settings above it', async () => {
  const host = sourceHost(SAMPLE_WORKSPACE)
  const index = indexAt()
  const context = host.context(index.directory)
  const request: IndexRequest = { ...REQUEST, within: 'src' }
  const { generation } = await refresh(host, index, request)
  expect(generation.coverage).toMatchObject({
    unsupportedFiles: 0,
    calls: { resolved: 4, unresolved: 1 }
  })
  expect(await index.sessions.status(context, request)).toMatchObject({ status: 'current' })
  host.state.disk.set('tsconfig.json', '{}')
  expect(await index.sessions.status(context, request)).toMatchObject({ status: 'outdated' })
  const next = await refresh(host, index, request, 'refresh-2')
  // Without the alias, `@app/index` names a package.
  expect(next.generation.coverage.calls).toMatchObject({ resolved: 2, outside: 5 })
  expect(host.state.pinned.size).toBe(0)
})

it('says when settings above the folder could not be read', async () => {
  const host = sourceHost(SAMPLE_WORKSPACE)
  const index = indexAt()
  const plain = host.context(index.directory)
  const context: IndexContext = {
    ...plain,
    sourceSnapshots: {
      ...plain.sourceSnapshots,
      async open(input) {
        const opened = await plain.sourceSnapshots.open(input)
        if (opened.status !== 'open' || input.select?.kind !== 'files') {
          return opened
        }
        const { coverage } = opened
        const omitted = { ...coverage.omitted, changed: 1, unavailable: 2 }
        return { ...opened, coverage: { ...coverage, state: 'incomplete', omitted } }
      }
    }
  }
  const request: IndexRequest = { ...REQUEST, within: 'src' }
  expect(await index.sessions.advance(context, request, 'operation-a')).toMatchObject({
    status: 'ready',
    generation: { coverage: { complete: false, configuration: { files: 1, unreadable: 1 } } }
  })
  expect(await index.sessions.status(context, request)).toMatchObject({ status: 'current' })
  expect(await index.sessions.status(plain, request)).toMatchObject({ status: 'outdated' })
})

it('keeps unsaved buffers in an index of their own', async () => {
  const host = sourceHost(SAMPLE_WORKSPACE)
  const index = indexAt()
  const context = host.context(index.directory)
  const saved = await refresh(host, index)
  const content = STORE.replace('id: string', 'id: number')
  const unsaved: IndexRequest = {
    ...REQUEST,
    overlays: [{ relativePath: 'src/store.ts', version: 'buffer-1', content }]
  }
  const draft = await refresh(host, index, unsaved, 'refresh-2')
  expect(draft.stats).toMatchObject({ filesParsed: 1, modulesLinked: 3 })
  expect(await index.sessions.status(context, REQUEST)).toMatchObject({
    status: 'current',
    generation: { id: saved.generation.id }
  })
  host.state.disk.set('src/store.ts', content)
  const written = await refresh(host, index, REQUEST, 'refresh-3')
  expect(written.generation.id).not.toBe(draft.generation.id)
  expect(written.generation.contentDigest).toBe(draft.generation.contentDigest)
})
