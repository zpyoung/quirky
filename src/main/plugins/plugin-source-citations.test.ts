import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  sourceCiteResult,
  sourceOpenCitedResult,
  type CitedLines
} from '../../shared/plugins/source-citations'
import { externalFileHandles } from './external-file-handle'
import { fileSightings } from './file-sighting'
import type { FileReferencesPort } from './plugin-file-references'
import { authorizeSource } from './plugin-source-identity'
import type { ResolvedSnapshotWorkspace } from './plugin-source-snapshots'
import { PluginWorkflows } from './plugin-workflows'
import { sourceCitationSeals } from './source-citation-seal'

const execFileAsync = promisify(execFile)
const PROJECT = 'project:service'
const MAIN = 'worktree:main'
const FILE = 'src/app.ts'
const OLD = 'one\ntwo\nthree\nfour\n'
const NEW = 'zero\none\ntwo\nthree\nfour\n'
const EDITED = 'zero\none\nTWO\nthree\nfour\n'
const cleanups: (() => unknown)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd }
  )
  return stdout.trim()
}

function citingPlugin(id: string, contracts: Record<string, number>) {
  const pluginKey = `lab.${id}`
  const plugin = authorizeSource(
    {
      pluginKey,
      rootDir: '/plugin',
      isDev: false,
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      generation: 'gen-1',
      manifest: pluginManifestSchema.parse({
        manifestVersion: 1,
        pluginApi: 2,
        publisher: 'lab',
        id,
        name: 'Explorer',
        version: '1.0.0',
        main: 'worker.mjs',
        engines: { quirky: '>=1.0.0' },
        requires: { commands: 1, projects: 1, invocation: 1, fileReferences: 1, ...contracts },
        capabilities: [{ kind: 'projects:read' }, { kind: 'fileReferences:use' }],
        contributes: { commands: [{ id: 'read', title: 'Read', internal: true }] }
      })
    },
    'installed',
    { projectGrants: { [pluginKey]: [PROJECT] } }
  )
  if ('error' in plugin) {
    throw new Error(plugin.error)
  }
  return plugin
}

/** One checkout with two commits of a file, and a working copy like the second. */
async function citationHost() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-citations-')))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const root = join(directory, 'main')
  const write = async (text: string) => {
    await mkdir(dirname(join(root, FILE)), { recursive: true })
    await writeFile(join(root, FILE), text)
  }
  const commit = async (text: string, message: string) => {
    await write(text)
    await git(root, 'add', '-A')
    await git(root, 'commit', '-qm', message)
    return git(root, 'rev-parse', 'HEAD')
  }
  await mkdir(root)
  await git(root, 'init', '-q')
  const base = await commit(OLD, 'first')
  const head = await commit(NEW, 'second')
  const workspaces = new Map<string, ResolvedSnapshotWorkspace>([
    [MAIN, { kind: 'git', path: root, remote: false }]
  ])
  const catalog = {
    projects: [{ id: 'service', displayName: 'Service', sourceRepoIds: ['service'] }],
    repos: [{ id: 'service', projectGroupId: null }],
    worktrees: [{ id: 'main', repoId: 'service', projectId: 'service' }],
    folders: [],
    groups: []
  }
  const grants: Record<string, string[]> = {
    'lab.explorer': [PROJECT],
    'lab.rival': [PROJECT],
    'lab.older': [PROJECT]
  }
  const desktop = {
    choose: vi.fn(async () => null),
    openFile: vi.fn(async (_workspaceId: string, _path: string, _line?: number) => {}),
    openFolder: vi.fn(),
    openDiff: vi.fn(),
    showExternal: vi.fn()
  }
  const key = join(directory, 'profile/file-reference-key')
  const port: FileReferencesPort = {
    resolveWorkspace: async (workspaceId) => workspaces.get(workspaceId) ?? null,
    handles: externalFileHandles(key),
    sightings: fileSightings(key),
    citations: sourceCitationSeals(key),
    desktop
  }
  const workflows = new PluginWorkflows(
    join(directory, 'profile'),
    undefined,
    async () => undefined,
    () => true,
    async () => {},
    async () => catalog,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { projectGrants: () => grants, fileReferences: port }
  )
  cleanups.push(() => workflows.close())
  const source = { 'fileReferences.source': 1 }
  const plugins = {
    explorer: citingPlugin('explorer', source),
    rival: citingPlugin('rival', source),
    older: citingPlugin('older', {})
  }
  workflows.reconcile(Object.values(plugins))
  const as = (plugin: ReturnType<typeof citingPlugin>) => {
    const call = workflows.bind(plugin)
    return {
      cite: async (citation: CitedLines) =>
        sourceCiteResult.parse(
          await call('fileReferences.cite', { projectKey: PROJECT, citations: [citation] })
        ).results[0]!,
      open: async (reference: string | undefined) =>
        sourceOpenCitedResult.parse(
          await call('fileReferences.openCited', { projectKey: PROJECT, reference })
        )
    }
  }
  return {
    root,
    base,
    head,
    write,
    workspaces,
    catalog,
    grants,
    desktop,
    port,
    explorer: as(plugins.explorer),
    rival: as(plugins.rival),
    older: as(plugins.older)
  }
}

const cited = (text: string, start: number, more: Partial<CitedLines> = {}): CitedLines => ({
  workspaceId: MAIN,
  path: FILE,
  contentDigest: digest(text),
  lines: { start, end: start + 1 },
  revision: { tree: 'working' },
  ...more
})

let host: Awaited<ReturnType<typeof citationHost>>
beforeEach(async () => {
  host = await citationHost()
})

it('opens cited lines of the working file and names nothing in the reference', async () => {
  const found = await host.explorer.cite(cited(NEW, 3))
  expect(found.state).toBe('available')
  expect(Buffer.from(found.reference ?? '', 'base64url').toString()).not.toContain('app.ts')
  expect(await host.explorer.open(found.reference)).toEqual({
    opened: true,
    result: { state: 'available' }
  })
  expect(host.desktop.openFile).toHaveBeenCalledExactlyOnceWith(MAIN, FILE, 3)
  expect(host.desktop.openDiff).not.toHaveBeenCalled()
})

it('opens each side of a diff between two commits', async () => {
  const older = { tree: 'commit', commit: host.base } as const
  const newer = { tree: 'commit', commit: host.head } as const
  const before = await host.explorer.cite(
    cited(OLD, 2, { revision: older, diff: { side: 'original', other: newer } })
  )
  const after = await host.explorer.cite(
    cited(NEW, 3, { revision: newer, diff: { side: 'modified', other: older } })
  )
  await host.explorer.open(before.reference)
  await host.explorer.open(after.reference)
  const target = {
    worktreeId: 'main',
    worktreePath: host.root,
    path: FILE,
    diff: { kind: 'range', base: host.base, head: host.head }
  }
  expect(host.desktop.openDiff.mock.calls).toEqual([
    [{ ...target, side: 'original', line: 2 }],
    [{ ...target, side: 'modified', line: 3 }]
  ])
})

it('shows a file of an old commit in the diff of that commit', async () => {
  const found = await host.explorer.cite(
    cited(OLD, 2, { revision: { tree: 'commit', commit: host.base } })
  )
  await host.explorer.open(found.reference)
  expect(host.desktop.openDiff).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      diff: { kind: 'commit', commit: host.base, parent: null },
      side: 'modified'
    })
  )
})

it('uses the working diff only when it shows the cited revisions', async () => {
  const change = cited(EDITED, 3, {
    diff: { side: 'modified', other: { tree: 'commit', commit: host.head } }
  })
  const opened = async () => {
    host.desktop.openDiff.mockClear()
    const found = await host.explorer.cite(change)
    await host.explorer.open(found.reference ?? 'none')
    return found.reason ?? host.desktop.openDiff.mock.calls[0]?.[0].diff.kind
  }
  await host.write(EDITED)
  expect(await opened()).toBe('unstaged')
  await git(host.root, 'add', '-A')
  expect(await opened()).toBe('staged')
  await host.write(`${NEW}five\n`)
  await git(host.root, 'add', '-A')
  await host.write(EDITED)
  expect(await opened()).toBe('diff')
})

it('keeps to the cited lines when the file changes after it was cited', async () => {
  const { reference } = await host.explorer.cite(cited(NEW, 2))
  await host.write(`${NEW}five\n`)
  expect(await host.explorer.open(reference)).toMatchObject({ opened: true })
  await host.write('zero\n')
  expect(await host.explorer.open(reference)).toEqual({
    opened: false,
    result: { state: 'changed', reason: 'lines' }
  })
  await rm(join(host.root, FILE))
  expect(await host.explorer.open(reference)).toEqual({
    opened: false,
    result: { state: 'missing' }
  })
  expect(host.desktop.openFile).toHaveBeenCalledOnce()
})

it.each([
  ['another text of the file', () => cited(OLD, 2), { state: 'changed', reason: 'lines' }],
  ['lines past the end of the file', () => cited(NEW, 5), { state: 'changed', reason: 'lines' }],
  [
    'a commit this repository lacks',
    () => cited(NEW, 2, { revision: { tree: 'commit', commit: 'd'.repeat(40) } }),
    { state: 'missing', reason: 'revision' }
  ],
  [
    'a workspace of no granted project',
    () => cited(NEW, 2, { workspaceId: 'worktree:other' }),
    { state: 'missing', reason: 'workspace' }
  ]
])('gives no reference for %s', async (_name, citation, refusal) => {
  expect(await host.explorer.cite(citation())).toEqual(refusal)
})

it('never says whether a guess at a file that may hold secrets was right', async () => {
  const text = 'PIN=1234\n'
  await writeFile(join(host.root, '.env'), text)
  await git(host.root, 'add', '-A')
  await git(host.root, 'commit', '-qm', 'third')
  const commit = await git(host.root, 'rev-parse', 'HEAD')
  const lines = { start: 1, end: 1 }
  for (const revision of [{ tree: 'working' }, { tree: 'commit', commit }] as const) {
    for (const guess of [text, 'PIN=0000\n']) {
      expect(await host.explorer.cite(cited(guess, 1, { path: '.env', lines, revision }))).toEqual({
        state: 'unsupported',
        reason: 'secret'
      })
    }
  }
})

it('never looks for a remote checkout on this computer', async () => {
  const { reference } = await host.explorer.cite(cited(NEW, 2))
  host.workspaces.set(MAIN, { kind: 'git', path: host.root, remote: true })
  const refusal = { state: 'unsupported', reason: 'remote' }
  expect(await host.explorer.cite(cited(NEW, 2))).toEqual(refusal)
  expect(await host.explorer.open(reference)).toEqual({ opened: false, result: refusal })
})

it('calls a workspace offline while the project has it but its host does not answer', async () => {
  const { reference } = await host.explorer.cite(cited(NEW, 2))
  host.workspaces.delete(MAIN)
  const refusal = { state: 'offline' }
  expect(await host.explorer.cite(cited(NEW, 2))).toEqual(refusal)
  expect(await host.explorer.open(reference)).toEqual({ opened: false, result: refusal })
})

it('honors a reference only for its plugin, grant and workspace', async () => {
  const { reference } = await host.explorer.cite(cited(NEW, 2))
  expect(await host.rival.open(reference)).toEqual({ opened: false, result: { state: 'missing' } })
  host.catalog.worktrees = []
  expect(await host.explorer.open(reference)).toMatchObject({
    opened: false,
    result: { reason: 'workspace' }
  })
  host.grants['lab.explorer'] = []
  await expect(host.explorer.open(reference)).rejects.toThrow('scope_denied')
  expect(host.desktop.openFile).not.toHaveBeenCalled()
})

it('opens nothing for a file handle or a sighting, sealed with the same key', async () => {
  const owner = { pluginKey: 'lab.explorer', projectKey: PROJECT }
  const { handles, sightings } = host.port
  const others = [
    await handles.issue(owner, { path: join(host.root, FILE), item: 'file' }),
    await sightings.issue(owner, {
      workspaceId: MAIN,
      identity: '1:1',
      bytes: '4',
      revision: digest(NEW),
      checkedOut: null,
      secretPlace: null
    })
  ]
  for (const reference of others) {
    expect(await host.explorer.open(reference)).toEqual({
      opened: false,
      result: { state: 'missing' }
    })
  }
  expect(host.desktop.openFile).not.toHaveBeenCalled()
})

it('needs the contract, and a window to open anything', async () => {
  await expect(host.older.cite(cited(NEW, 2))).rejects.toThrow('unsupported_contract')
  const { reference } = await host.explorer.cite(cited(NEW, 2))
  delete host.port.desktop
  expect(await host.explorer.open(reference)).toEqual({
    opened: false,
    result: { state: 'unsupported' }
  })
})
