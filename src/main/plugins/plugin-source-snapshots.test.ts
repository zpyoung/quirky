import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  sourceSnapshotCloseResult,
  sourceSnapshotListResult,
  sourceSnapshotOpenResult,
  sourceSnapshotReadResult
} from '../../shared/plugins/source-snapshots'
import { PinnedSourceTrees } from './pinned-source-trees'
import { authorizeSource } from './plugin-source-identity'
import type { ResolvedSnapshotWorkspace } from './plugin-source-snapshots'
import { PluginWorkflows } from './plugin-workflows'

const execFileAsync = promisify(execFile)
const PROJECT = 'project:service'
const MAIN = 'worktree:main'
const SIBLING = 'worktree:sibling'
const FOLDER = 'folder:notes'
const cleanups: (() => unknown)[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

async function makeTempDir(): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-source-')))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  return directory
}

async function writeTree(root: string, files: Record<string, string | Buffer>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd }
  )
  return stdout.trim()
}

const manifestInput = {
  manifestVersion: 1,
  pluginApi: 2,
  publisher: 'lab',
  id: 'reader',
  name: 'Source reader',
  version: '1.0.0',
  main: 'worker.mjs',
  engines: { quirky: '>=1.0.0' },
  requires: {
    commands: 1,
    projects: 1,
    invocation: 1,
    sourceSnapshots: 1,
    'sourceSnapshots.pinned': 1
  },
  capabilities: [{ kind: 'projects:read' }, { kind: 'sourceSnapshots:read' }],
  contributes: { commands: [{ id: 'read', title: 'Read', internal: true }] }
}

function sourcePlugin(
  id: string,
  projectScopes: string[],
  requires: Record<string, number> = manifestInput.requires
) {
  const pluginKey = `lab.${id}`
  const plugin = authorizeSource(
    {
      pluginKey,
      rootDir: '/plugin',
      isDev: false,
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      generation: 'gen-1',
      manifest: pluginManifestSchema.parse({ ...manifestInput, id, requires })
    },
    'installed',
    { projectGrants: { [pluginKey]: projectScopes } }
  )
  if ('error' in plugin) {
    throw new Error(plugin.error)
  }
  return plugin
}

function readsAs(plugin: ReturnType<typeof sourcePlugin>, workflows: PluginWorkflows) {
  const call = workflows.bind(plugin)
  return {
    open: async (input: Record<string, unknown> = {}) =>
      sourceSnapshotOpenResult.parse(
        await call('sourceSnapshots.open', {
          operationId: 'op',
          projectKey: PROJECT,
          workspaceId: MAIN,
          ...input
        })
      ),
    list: async (handle: string, input: Record<string, unknown> = {}) =>
      sourceSnapshotListResult.parse(
        await call('sourceSnapshots.list', { projectKey: PROJECT, handle, ...input })
      ),
    read: async (handle: string, relativePath: string, input: Record<string, unknown> = {}) =>
      sourceSnapshotReadResult.parse(
        await call('sourceSnapshots.read', { projectKey: PROJECT, handle, relativePath, ...input })
      ),
    close: async (target: Record<string, unknown>) =>
      sourceSnapshotCloseResult.parse(
        await call('sourceSnapshots.close', { projectKey: PROJECT, ...target })
      )
  }
}
type SourceReader = ReturnType<typeof readsAs>

async function opened(reader: SourceReader, input: Record<string, unknown> = {}) {
  const result = await reader.open(input)
  if (result.status !== 'open') {
    throw new Error(JSON.stringify(result))
  }
  return result
}

async function manifestOf(reader: SourceReader, handle: string, projectKey = PROJECT) {
  const page = await reader.list(handle, { projectKey })
  if (page.status !== 'ok') {
    throw new Error(page.reason)
  }
  return page.items
}

async function pathsOf(reader: SourceReader, handle: string, projectKey = PROJECT) {
  return (await manifestOf(reader, handle, projectKey)).map((item) => item.relativePath)
}

/** A host with a repository, its sibling worktree, a plain folder and another project's checkout. */
async function sourceHost() {
  const directory = await makeTempDir()
  const main = join(directory, 'main')
  const sibling = join(directory, 'sibling')
  const folder = join(directory, 'notes')
  const other = join(directory, 'other')
  await mkdir(main)
  await git(main, 'init', '--initial-branch=main')
  await writeTree(main, { 'src/app.ts': 'one\ntwo\nthree\n', '.gitignore': 'ignored/\n' })
  await git(main, 'add', '.')
  await git(main, 'commit', '-m', 'init')
  await git(main, 'worktree', 'add', '-b', 'feature', sibling)
  await writeTree(folder, { 'plan.md': 'plan\n' })
  await writeTree(other, { 'secret-plan.md': 'other project\n' })

  const workspaces = new Map<string, ResolvedSnapshotWorkspace>([
    [MAIN, { kind: 'git', path: main, remote: false }],
    [SIBLING, { kind: 'git', path: sibling, remote: false }],
    [FOLDER, { kind: 'folder', path: folder, remote: false }],
    ['worktree:other', { kind: 'git', path: other, remote: false }]
  ])
  const catalog = {
    projects: [
      { id: 'service', displayName: 'Service', sourceRepoIds: ['service'] },
      { id: 'other', displayName: 'Other', sourceRepoIds: ['other'] }
    ],
    repos: [
      { id: 'service', projectGroupId: null },
      { id: 'other', projectGroupId: null }
    ],
    worktrees: [
      { id: 'main', repoId: 'service', projectId: 'service' },
      { id: 'sibling', repoId: 'service', projectId: 'service' },
      { id: 'other', repoId: 'other', projectId: 'other' }
    ],
    folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
    groups: []
  }
  const grants: Record<string, string[]> = {
    'lab.reader': [PROJECT, FOLDER],
    'lab.rival': [PROJECT, FOLDER]
  }
  const hooks = { resolve: async () => {}, approve: () => true }
  const pinnedTrees = new PinnedSourceTrees()
  const workflows = new PluginWorkflows(
    join(directory, 'profile'),
    undefined,
    async () => undefined,
    () => hooks.approve(),
    async () => {},
    async () => catalog,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      projectGrants: () => grants,
      sourceSnapshots: {
        resolveWorkspace: async (workspaceId) => {
          await hooks.resolve()
          return workspaces.get(workspaceId) ?? null
        },
        pinnedTrees
      }
    }
  )
  cleanups.push(() => workflows.close())
  const plugin = sourcePlugin('reader', [PROJECT, FOLDER])
  const rival = sourcePlugin('rival', [PROJECT, FOLDER])
  workflows.reconcile([plugin, rival])
  return {
    directory,
    main,
    sibling,
    folder,
    workspaces,
    catalog,
    grants,
    hooks,
    pinnedTrees,
    workflows,
    plugin,
    reader: readsAs(plugin, workflows),
    rival: readsAs(rival, workflows)
  }
}

let host: Awaited<ReturnType<typeof sourceHost>>
beforeEach(async () => {
  host = await sourceHost()
})

it.each([
  [
    'a contract version this host lacks',
    { requires: { ...manifestInput.requires, sourceSnapshots: 2 } },
    'unsupported_contract: sourceSnapshots@2'
  ],
  [
    'the contract without its permission',
    { capabilities: [{ kind: 'projects:read' }] },
    'sourceSnapshots requires'
  ],
  [
    'the permission without an authenticated caller',
    { requires: { commands: 1, projects: 1, sourceSnapshots: 1 } },
    'sourceSnapshots requires'
  ],
  [
    'pinned trees without the contract they extend',
    {
      requires: { commands: 1, projects: 1, invocation: 1, 'sourceSnapshots.pinned': 1 },
      capabilities: [{ kind: 'projects:read' }]
    },
    'sourceSnapshots.pinned@1 requires sourceSnapshots@1'
  ]
])('refuses a manifest with %s', (_name, change, message) => {
  const parsed = pluginManifestSchema.safeParse({ ...manifestInput, ...change })
  expect(parsed.error?.issues.map((issue) => issue.message).join('\n')).toContain(message)
})

describe('what a snapshot covers', () => {
  it('keeps sibling worktrees of one project apart', async () => {
    await writeTree(host.sibling, { 'src/app.ts': 'sibling edit\n' })
    const ours = await opened(host.reader, { operationId: 'main' })
    const theirs = await opened(host.reader, { operationId: 'sibling', workspaceId: SIBLING })
    expect(ours.source.manifestDigest).not.toBe(theirs.source.manifestDigest)
    expect(ours.source.headCommit).toBe(theirs.source.headCommit)
    expect(await host.reader.read(ours.handle, 'src/app.ts')).toMatchObject({
      text: 'one\ntwo\nthree\n',
      citation: { source: { workspaceId: MAIN } }
    })
    expect(await host.reader.read(theirs.handle, 'src/app.ts')).toMatchObject({
      text: 'sibling edit\n',
      citation: { source: { workspaceId: SIBLING } }
    })
  })

  it('reads HEAD, the base it left and dirty files as separate trees', async () => {
    const base = await git(host.main, 'rev-parse', 'HEAD')
    await writeTree(host.main, { 'src/app.ts': 'committed\n' })
    await git(host.main, 'commit', '-am', 'second')
    const head = await git(host.main, 'rev-parse', 'HEAD')
    await writeTree(host.main, { 'src/app.ts': 'dirty\n', 'src/new.ts': 'new\n' })
    // A sibling's later commit is not part of this checkout's history.
    await writeTree(host.sibling, { 'src/app.ts': 'unrelated branch\n' })
    await git(host.sibling, 'commit', '-am', 'elsewhere')
    const elsewhere = await git(host.sibling, 'rev-parse', 'HEAD')

    const texts: unknown[] = []
    for (const tree of ['working', 'head', 'base']) {
      const snapshot = await opened(host.reader, { operationId: tree, tree, base: elsewhere })
      expect(snapshot.source).toMatchObject({ tree, headCommit: head, baseCommit: base })
      texts.push(await host.reader.read(snapshot.handle, 'src/app.ts'))
    }
    expect(texts).toMatchObject([
      { text: 'dirty\n' },
      { text: 'committed\n' },
      { text: 'one\ntwo\nthree\n' }
    ])
  })

  it('keeps an unsaved buffer apart from the saved file', async () => {
    const saved = await opened(host.reader, { operationId: 'saved' })
    const buffers = await Promise.all(
      ['v1', 'v2'].map((version) =>
        opened(host.reader, {
          operationId: version,
          overlays: [{ relativePath: 'src/app.ts', version, content: `buffer ${version}\n` }]
        })
      )
    )
    // Same text as the file, but still an unsaved version of it.
    const unedited = await opened(host.reader, {
      operationId: 'unedited',
      overlays: [{ relativePath: 'src/app.ts', version: 'v3', content: 'one\ntwo\nthree\n' }]
    })
    const digests = [saved, ...buffers, unedited].map(({ source }) => source.manifestDigest)
    expect(new Set(digests).size).toBe(4)
    expect(await host.reader.read(buffers[0]!.handle, 'src/app.ts')).toMatchObject({
      text: 'buffer v1\n'
    })
    expect(await host.reader.read(saved.handle, 'src/app.ts')).toMatchObject({
      text: 'one\ntwo\nthree\n'
    })
    expect(await manifestOf(host.reader, buffers[1]!.handle)).toContainEqual(
      expect.objectContaining({
        relativePath: 'src/app.ts',
        origin: 'overlay',
        overlayVersion: 'v2'
      })
    )
  })

  it('identifies a plain folder by its contents and never by a commit', async () => {
    const input = { workspaceId: FOLDER, projectKey: FOLDER }
    const first = await opened(host.reader, { ...input, operationId: 'first' })
    expect(first.source).toMatchObject({ kind: 'folder', headCommit: null, baseCommit: null })
    await writeTree(host.folder, { 'plan.md': 'changed\n' })
    const second = await opened(host.reader, { ...input, operationId: 'second' })
    expect(second.source.manifestDigest).not.toBe(first.source.manifestDigest)
    expect(await host.reader.open({ ...input, operationId: 'head', tree: 'head' })).toEqual({
      status: 'unavailable',
      reason: 'no_revisions'
    })
  })

  it('honors the ignore rules of repositories inside a plain folder', async () => {
    const nested = join(host.folder, 'app')
    await writeTree(nested, { '.gitignore': 'private/\n', 'a.ts': 'a\n', 'private/b.ts': 'b\n' })
    await git(nested, 'init')
    const input = { workspaceId: FOLDER, projectKey: FOLDER }
    const snapshot = await opened(host.reader, input)
    expect(await pathsOf(host.reader, snapshot.handle, FOLDER)).toEqual([
      'app/.gitignore',
      'app/a.ts',
      'plan.md'
    ])
  })

  it('leaves out secrets, ignored, generated, binary, oversized and linked files', async () => {
    const outside = join(host.directory, 'outside.ts')
    await writeFile(outside, 'outside\n')
    await writeTree(host.main, {
      '.env.local': 'TOKEN=1\n',
      'deploy/id_ed25519': 'key\n',
      'ignored/cache.ts': 'cache\n',
      'pnpm-lock.yaml': 'lock\n',
      'image.dat': Buffer.from([1, 0, 2]),
      'latin1.txt': Buffer.from([0x63, 0xe9]),
      'huge.ts': ''
    })
    await truncate(join(host.main, 'huge.ts'), 1024 * 1024 + 1)
    await symlink(outside, join(host.main, 'link.ts'))
    const snapshot = await opened(host.reader)
    expect(await pathsOf(host.reader, snapshot.handle)).toEqual(['.gitignore', 'src/app.ts'])
    expect(snapshot.coverage).toMatchObject({
      state: 'complete',
      files: 2,
      omitted: { secret: 2, generated: 1, binary: 2, oversized: 1, link: 1 }
    })
    expect(JSON.stringify(snapshot)).not.toMatch(/\.env|id_ed25519|outside|link\.ts/)
  })

  it('calls a snapshot incomplete when a file it was asked for is a secret', async () => {
    const select = {
      kind: 'files',
      files: [{ relativePath: 'src/app.ts' }, { relativePath: '.env' }]
    }
    const before = await opened(host.reader, { operationId: 'missing', select })
    await writeTree(host.main, { '.env': 'TOKEN=1\n' })
    const after = await opened(host.reader, { operationId: 'present', select })
    expect(after.coverage).toMatchObject({ state: 'incomplete', files: 1, omitted: { secret: 1 } })
    expect(after.coverage).toEqual(before.coverage)
  })

  it('reads one folder of a workspace and pages its manifest', async () => {
    await writeTree(host.main, { 'src/b.ts': 'b\n', 'src/c.ts': 'c\n', 'srcs/d.ts': 'd\n' })
    const { handle } = await opened(host.reader, { select: { kind: 'tree', within: 'src' } })
    const first = await host.reader.list(handle, { limit: 2 })
    expect(first).toMatchObject({
      items: [{ relativePath: 'src/app.ts', lines: 3, origin: 'working' }, { lines: 1 }],
      cursor: '2'
    })
    expect(await host.reader.list(handle, { limit: 2, cursor: '2' })).toMatchObject({
      items: [{ relativePath: 'src/c.ts' }],
      cursor: null
    })
  })

  it.each([
    ['missing', 'unavailable'],
    ['dist/assets', 'generated']
  ])('says why the folder %s holds nothing', async (within, reason) => {
    await writeTree(host.folder, { 'dist/assets/app.js': 'built\n' })
    const { coverage } = await opened(host.reader, {
      projectKey: FOLDER,
      workspaceId: FOLDER,
      select: { kind: 'tree', within }
    })
    expect(coverage).toMatchObject({ files: 0, omitted: { [reason]: 1 } })
  })

  it('pages a long range on whole characters', async () => {
    const text = `x${'é'.repeat(50_000)}\nend\n`
    await writeTree(host.main, { 'long.ts': text })
    const { handle } = await opened(host.reader)
    const pages: string[] = []
    let cursor: string | null = null
    do {
      const page = await host.reader.read(handle, 'long.ts', cursor ? { cursor } : {})
      if (page.status !== 'ok') {
        throw new Error(page.status)
      }
      expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(64 * 1024)
      pages.push(page.text)
      cursor = page.cursor
    } while (cursor)
    expect(pages.length).toBe(2)
    expect(pages.join('')).toBe(text)
  })
})

describe('who may read', () => {
  it.each([
    ['another project', { projectKey: 'project:other', workspaceId: 'worktree:other' }],
    ['another project behind an approved key', { workspaceId: 'worktree:other' }],
    ['a folder behind a project key', { workspaceId: FOLDER }],
    ['an unknown workspace', { workspaceId: 'worktree:/private/tmp/anything' }]
  ])('refuses %s without naming it', async (_name, input) => {
    await expect(host.reader.open(input)).rejects.toThrow(/^scope_denied$/)
  })

  it.each([
    '../other/secret-plan.md',
    'src/../../other/secret-plan.md',
    '/etc/passwd',
    '.git/config',
    '.GIT/config',
    'src//app.ts'
  ])('refuses the path %s', async (relativePath) => {
    const { handle } = await opened(host.reader)
    await expect(host.reader.read(handle, relativePath)).rejects.toThrow()
    await expect(
      host.reader.open({
        operationId: 'files',
        select: { kind: 'files', files: [{ relativePath }] }
      })
    ).rejects.toThrow()
    await expect(
      host.reader.open({ operationId: 'within', select: { kind: 'tree', within: relativePath } })
    ).rejects.toThrow()
  })

  it('never follows a link, even one that replaces a folder after the snapshot', async () => {
    const outside = join(host.directory, 'outside')
    await writeTree(outside, { 'app.ts': 'one\ntwo\nthree\n', 'deep.ts': 'outside\n' })
    await symlink(outside, join(host.main, 'linked'))
    const { handle } = await opened(host.reader)
    expect(await host.reader.read(handle, 'linked/deep.ts')).toEqual({
      status: 'unavailable',
      reason: 'not_in_snapshot'
    })
    await rename(join(host.main, 'src'), join(host.main, 'moved'))
    await symlink(outside, join(host.main, 'src'))
    expect(await host.reader.read(handle, 'src/app.ts')).toEqual({ status: 'stale' })
  })

  it('answers alike for missing, ignored and linked files that are asked for', async () => {
    const outside = join(host.directory, 'outside')
    await writeTree(outside, { 'a.ts': 'outside\n' })
    await writeTree(host.main, { 'ignored/a.ts': 'ignored\n' })
    await symlink(outside, join(host.main, 'linked'))
    const answers: unknown[] = []
    for (const relativePath of ['missing/a.ts', 'ignored/a.ts', 'linked/a.ts']) {
      const snapshot = await opened(host.reader, {
        operationId: relativePath.replace('/', '-'),
        select: { kind: 'files', files: [{ relativePath }] }
      })
      answers.push([snapshot.coverage, await host.reader.read(snapshot.handle, relativePath)])
    }
    expect(answers[0]).toMatchObject([{ state: 'incomplete', omitted: { unavailable: 1 } }, {}])
    expect(answers[1]).toEqual(answers[0])
    expect(answers[2]).toEqual(answers[0])
  })

  it('answers alike for closed, foreign, cross-project and invented handles', async () => {
    const { handle } = await opened(host.reader)
    const refused = { status: 'unavailable', reason: 'handle_unavailable' }
    expect(await host.rival.read(handle, 'src/app.ts')).toEqual(refused)
    expect(await host.rival.list(handle)).toEqual(refused)
    expect(await host.rival.close({ handle })).toEqual({ closed: false, usage: null })
    expect(await host.reader.read(handle, 'src/app.ts', { projectKey: FOLDER })).toEqual(refused)
    expect(await host.reader.read(crypto.randomUUID(), 'src/app.ts')).toEqual(refused)
    await host.reader.close({ handle })
    expect(await host.reader.read(handle, 'src/app.ts')).toEqual(refused)
  })

  it.each([
    [
      'the owner withdraws the project',
      () => {
        host.grants['lab.reader'] = [FOLDER]
        return () => {
          host.grants['lab.reader'] = [PROJECT, FOLDER]
        }
      }
    ],
    [
      'the worktree leaves the project',
      () => {
        const { worktrees } = host.catalog
        host.catalog.worktrees = worktrees.filter((tree) => tree.id !== 'main')
        return () => {
          host.catalog.worktrees = worktrees
        }
      }
    ]
  ])('checks access again on every read and stops when %s', async (_name, withdraw) => {
    const { handle } = await opened(host.reader)
    expect(await host.reader.read(handle, 'src/app.ts')).toMatchObject({ status: 'ok' })
    const restore = withdraw()
    await expect(host.reader.read(handle, 'src/app.ts')).rejects.toThrow(/^scope_denied$/)
    restore()
    // Access that comes back does not bring an old snapshot with it.
    expect(await host.reader.list(handle)).toEqual({
      status: 'unavailable',
      reason: 'handle_unavailable'
    })
  })

  it('stops a read whose grant ends while it runs', async () => {
    const { handle } = await opened(host.reader)
    host.hooks.resolve = async () => {
      host.grants['lab.reader'] = []
    }
    await expect(host.reader.read(handle, 'src/app.ts')).rejects.toThrow(/^scope_denied$/)
  })

  it('drops every handle when the plugin unloads, even if it returns unchanged', async () => {
    const { handle } = await opened(host.reader)
    host.workflows.reconcile([])
    await expect(host.reader.read(handle, 'src/app.ts')).rejects.toThrow(/^stale_generation$/)
    host.workflows.reconcile([host.plugin])
    expect(await host.reader.read(handle, 'src/app.ts')).toEqual({
      status: 'unavailable',
      reason: 'handle_unavailable'
    })
  })

  it('refuses another host and a workspace that lives over a remote connection', async () => {
    expect(await host.reader.open({ hostId: 'ssh:elsewhere' })).toEqual({
      status: 'unavailable',
      reason: 'wrong_host'
    })
    host.workspaces.set(MAIN, { kind: 'git', path: host.main, remote: true })
    expect(await host.reader.open()).toEqual({
      status: 'unavailable',
      reason: 'peer_unsupported'
    })
  })

  it('keeps paths out of every failure', async () => {
    host.workspaces.set(MAIN, { kind: 'git', path: join(host.directory, 'gone'), remote: false })
    expect(await host.reader.open()).toEqual({ status: 'unavailable', reason: 'unreadable' })
    host.workspaces.set(MAIN, { kind: 'git', path: host.folder, remote: false })
    expect(await host.reader.open()).toEqual({ status: 'unavailable', reason: 'git_unreadable' })
  })
})

describe('changes and endings', () => {
  it('reports a file edited after the snapshot as stale instead of its new text', async () => {
    const { handle } = await opened(host.reader)
    await writeTree(host.main, { 'src/app.ts': 'edited since\n' })
    expect(await host.reader.read(handle, 'src/app.ts')).toEqual({ status: 'stale' })
    // The recorded bytes coming back makes the snapshot readable again.
    await writeTree(host.main, { 'src/app.ts': 'one\ntwo\nthree\n' })
    expect(await host.reader.read(handle, 'src/app.ts')).toMatchObject({ status: 'ok' })
    expect(await host.reader.close({ handle })).toMatchObject({
      closed: true,
      usage: { reads: 1, bytesRead: 14, staleReads: 1, cancelledReads: 0 }
    })
  })

  it('marks a snapshot incomplete when a file appears while it is taken', async () => {
    let checks = 0
    host.hooks.resolve = async () => {
      checks = 1
    }
    // The first check after the workspace is resolved comes between listing and reading.
    host.hooks.approve = () => {
      if (checks === 1) {
        checks = 2
        writeFileSync(join(host.main, 'src/late.ts'), 'late\n')
      }
      return true
    }
    const snapshot = await opened(host.reader)
    expect(snapshot.coverage).toMatchObject({ state: 'incomplete', omitted: { changed: 1 } })
    expect(await pathsOf(host.reader, snapshot.handle)).toEqual(['.gitignore', 'src/app.ts'])
  })

  it('releases a snapshot when it expires', async () => {
    const { handle, expiresAt } = await opened(host.reader, { ttlSeconds: 30 })
    vi.useFakeTimers({ toFake: ['Date'], now: expiresAt })
    expect(await host.reader.read(handle, 'src/app.ts')).toEqual({
      status: 'unavailable',
      reason: 'handle_unavailable'
    })
    expect(await host.reader.close({ handle })).toEqual({ closed: false, usage: null })
  })

  it('cancels an open whose handle never arrived and frees its place', async () => {
    const reached = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    host.hooks.resolve = async () => {
      reached.resolve()
      await gate.promise
    }
    const pending = host.reader.open({ operationId: 'lost' })
    await reached.promise
    expect(await host.reader.open({ operationId: 'lost' })).toEqual({
      status: 'unavailable',
      reason: 'operation_in_use'
    })
    expect(await host.reader.close({ operationId: 'lost' })).toEqual({ closed: true, usage: null })
    gate.resolve()
    expect(await pending).toEqual({ status: 'cancelled' })
    expect(await host.reader.open({ operationId: 'lost' })).toMatchObject({ status: 'open' })
  })

  it('cancels a read in progress when its snapshot closes', async () => {
    const { handle } = await opened(host.reader)
    const reached = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    host.hooks.resolve = async () => {
      reached.resolve()
      await gate.promise
    }
    const pending = host.reader.read(handle, 'src/app.ts')
    await reached.promise
    expect(await host.reader.close({ handle })).toMatchObject({
      closed: true,
      usage: { reads: 0, cancelledReads: 1 }
    })
    gate.resolve()
    expect(await pending).toEqual({ status: 'cancelled' })
  })

  it('limits open snapshots for each plugin', async () => {
    for (let index = 0; index < 8; index += 1) {
      await opened(host.reader, { operationId: `op-${index}` })
    }
    expect(await host.reader.open({ operationId: 'one-more' })).toEqual({
      status: 'unavailable',
      reason: 'too_many_handles'
    })
    expect(await host.rival.open()).toMatchObject({ status: 'open' })
    await host.reader.close({ operationId: 'op-0' })
    expect(await host.reader.open({ operationId: 'one-more' })).toMatchObject({ status: 'open' })
  })

  it('starts nothing the repository configures and leaves the checkout as it was', async () => {
    const marker = join(host.directory, 'executed')
    const program = join(host.directory, 'program.sh')
    await writeFile(program, `#!/bin/sh\ntouch '${marker}'\ncat\n`)
    await chmod(program, 0o755)
    await writeTree(host.main, { '.gitattributes': '*.ts filter=run diff=run\n' })
    await git(host.main, 'add', '.gitattributes')
    await git(host.main, 'commit', '-m', 'attributes')
    await git(host.main, 'config', 'core.fsmonitor', program)
    await git(host.main, 'config', 'filter.run.clean', program)
    await git(host.main, 'config', 'filter.run.smudge', program)
    await git(host.main, 'config', 'diff.run.textconv', program)
    await rm(marker, { force: true })
    // An index with stale file times is what a careless `git status` would rewrite.
    await writeTree(host.main, { 'src/app.ts': 'one\ntwo\nthree\n' })
    const index = join(host.main, '.git/index')
    const before = await readFile(index)
    for (const tree of ['working', 'head']) {
      const { handle } = await opened(host.reader, { operationId: tree, tree })
      expect(await host.reader.read(handle, 'src/app.ts')).toMatchObject({ status: 'ok' })
    }
    expect(existsSync(marker)).toBe(false)
    expect(await readFile(index)).toEqual(before)
    expect(await readFile(join(host.main, 'src/app.ts'), 'utf8')).toBe('one\ntwo\nthree\n')
  })
})

describe('trees the host pinned', () => {
  const pinned = (pin: string, input: Record<string, unknown> = {}) => ({
    operationId: 'pinned',
    tree: 'pinned',
    pin,
    ...input
  })

  it('reads a tree that no commit names, whatever HEAD and the disk do afterwards', async () => {
    await writeTree(host.main, { 'src/app.ts': 'as the turn left it\n', '.env': 'TOKEN=1\n' })
    await git(host.main, 'add', '.')
    const tree = await git(host.main, 'write-tree')
    await git(host.main, 'reset', '--hard')
    const pin = host.pinnedTrees.pin({ projectKey: PROJECT, workspaceId: MAIN, tree })
    const before = await opened(host.reader, pinned(pin))
    await writeTree(host.main, { 'src/app.ts': 'later\n' })
    await git(host.main, 'commit', '-am', 'later')

    expect(await host.reader.read(before.handle, 'src/app.ts')).toMatchObject({
      text: 'as the turn left it\n'
    })
    expect(before.coverage.omitted.secret).toBe(1)
    const after = await opened(host.reader, pinned(pin, { operationId: 'again' }))
    expect(after.source).toEqual({
      ...before.source,
      tree: 'pinned',
      headCommit: null,
      baseCommit: null
    })
  })

  it('reads only the part of the tree below a folder workspace', async () => {
    const nested = join(host.main, 'src')
    host.workspaces.set(FOLDER, { kind: 'folder', path: nested, remote: false })
    const tree = await git(host.main, 'rev-parse', 'HEAD^{tree}')
    const pin = host.pinnedTrees.pin({ projectKey: FOLDER, workspaceId: FOLDER, tree })
    const { handle } = await opened(
      host.reader,
      pinned(pin, { projectKey: FOLDER, workspaceId: FOLDER })
    )
    expect(await pathsOf(host.reader, handle, FOLDER)).toEqual(['app.ts'])
  })

  it('reads a tree of a repository inside the workspace by its paths from the workspace', async () => {
    const nested = join(host.folder, 'app')
    await writeTree(nested, { 'src/app.ts': 'nested\n', '.env': 'TOKEN=1\n' })
    await git(nested, 'init')
    await git(nested, 'add', '.')
    const tree = await git(nested, 'write-tree')
    const owner = { projectKey: FOLDER, workspaceId: FOLDER }
    const pin = host.pinnedTrees.pin({ ...owner, tree, repository: 'app' })
    const { handle, coverage } = await opened(
      host.reader,
      pinned(pin, { ...owner, select: { kind: 'tree', within: 'app' } })
    )
    expect(coverage).toMatchObject({ state: 'complete', omitted: { secret: 1 } })
    expect(await pathsOf(host.reader, handle, FOLDER)).toEqual(['app/src/app.ts'])
    expect(await host.reader.read(handle, 'app/src/app.ts', { projectKey: FOLDER })).toMatchObject({
      status: 'ok',
      text: 'nested\n'
    })

    await rm(nested, { recursive: true })
    expect(await host.reader.open(pinned(pin, { ...owner, operationId: 'gone' }))).toEqual({
      status: 'unavailable',
      reason: 'pin_unavailable'
    })
  })

  it('answers alike for a pin of another workspace, an invented one and a removed tree', async () => {
    const tree = await git(host.main, 'rev-parse', 'HEAD^{tree}')
    const elsewhere = { projectKey: PROJECT, workspaceId: SIBLING }
    const pins = [
      host.pinnedTrees.pin({ ...elsewhere, tree }),
      'a'.repeat(64),
      host.pinnedTrees.pin({ projectKey: PROJECT, workspaceId: MAIN, tree: 'b'.repeat(40) })
    ]
    for (const pin of pins) {
      expect(await host.reader.open(pinned(pin))).toEqual({
        status: 'unavailable',
        reason: 'pin_unavailable'
      })
    }
  })

  it('serves no pin to a plugin that did not ask for the contract', async () => {
    const { 'sourceSnapshots.pinned': _, ...requires } = manifestInput.requires
    host.grants['lab.older'] = [PROJECT]
    const older = sourcePlugin('older', [PROJECT], requires)
    host.workflows.reconcile([host.plugin, older])
    const tree = await git(host.main, 'rev-parse', 'HEAD^{tree}')
    const pin = host.pinnedTrees.pin({ projectKey: PROJECT, workspaceId: MAIN, tree })
    await expect(readsAs(older, host.workflows).open(pinned(pin))).rejects.toThrow(
      'unsupported_contract'
    )
  })
})

describe('citing a passage without keeping access', () => {
  it.each([
    ['a worktree', MAIN, PROJECT, 'src/app.ts', 'two\nthree\n'],
    ['a plain folder', FOLDER, FOLDER, 'steps.md', 'second\nthird\n']
  ])(
    'resolves a range from %s until the file changes',
    async (_name, workspaceId, projectKey, relativePath, passage) => {
      await writeTree(host.folder, { 'steps.md': 'first\nsecond\nthird\n' })
      const workspace = { workspaceId, projectKey }
      const { handle, source } = await opened(host.reader, { ...workspace, operationId: 'cite' })
      const range = { startLine: 2, endLine: 3 }
      const cited = await host.reader.read(handle, relativePath, { projectKey, ...range })
      if (cited.status !== 'ok') {
        throw new Error(cited.status)
      }
      expect(cited.text).toBe(passage)
      const { citation } = cited
      const root = projectKey === FOLDER ? host.folder : host.main
      const saved = await readFile(join(root, relativePath), 'utf8')
      expect(citation).toEqual({
        source,
        coverage: 'complete',
        anchor: { relativePath, ...range, contentDigest: sha256(saved) }
      })
      expect(JSON.stringify(citation)).not.toContain(handle)
      await host.reader.close({ projectKey, handle })
      expect(await host.reader.read(handle, relativePath, { projectKey })).toEqual({
        status: 'unavailable',
        reason: 'handle_unavailable'
      })

      const { contentDigest } = citation.anchor
      const select = { kind: 'files', files: [{ relativePath, contentDigest }] }
      const again = await opened(host.reader, { ...workspace, operationId: 'resolve', select })
      expect(
        await host.reader.read(again.handle, relativePath, { projectKey, ...range })
      ).toMatchObject({ text: passage })

      await writeTree(root, { [relativePath]: 'a\nreplacement\nfile\n' })
      const replaced = await opened(host.reader, { ...workspace, operationId: 'replaced', select })
      expect(replaced.coverage).toMatchObject({ state: 'incomplete', omitted: { changed: 1 } })
      expect(await pathsOf(host.reader, replaced.handle, projectKey)).toEqual([])
      expect(
        await host.reader.read(replaced.handle, relativePath, { projectKey, ...range })
      ).toEqual({ status: 'stale' })
    }
  )
})
