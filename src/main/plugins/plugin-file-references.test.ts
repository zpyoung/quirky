import { execFileSync } from 'node:child_process'
import { link, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  fileReferenceInspectResult,
  fileReferenceOpenResult,
  fileReferencePickResult,
  type FileReference
} from '../../shared/plugins/file-references'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { externalFileHandles } from './external-file-handle'
import { fileSightings } from './file-sighting'
import type { FileReferencesPort } from './plugin-file-references'
import { sourceCitationSeals } from './source-citation-seal'
import { authorizeSource } from './plugin-source-identity'
import type { ResolvedSnapshotWorkspace } from './plugin-source-snapshots'
import { PluginWorkflows } from './plugin-workflows'

const PROJECT = 'project:service'
const MAIN = 'worktree:main'
const SIBLING = 'worktree:sibling'
const FOLDER = 'folder:notes'
const TEXT = 'one\ntwo\nthree\nfour\n'
const cleanups: (() => unknown)[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
}

const manifestInput = {
  manifestVersion: 1,
  pluginApi: 2,
  publisher: 'lab',
  id: 'library',
  name: 'Library',
  version: '1.0.0',
  main: 'worker.mjs',
  engines: { quirky: '>=1.0.0' },
  requires: { commands: 1, projects: 1, invocation: 1, fileReferences: 1 },
  capabilities: [{ kind: 'projects:read' }, { kind: 'fileReferences:use' }],
  contributes: { commands: [{ id: 'keep', title: 'Keep', internal: true }] }
}

function libraryPlugin(id: string) {
  const pluginKey = `lab.${id}`
  const plugin = authorizeSource(
    {
      pluginKey,
      rootDir: '/plugin',
      isDev: false,
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      generation: 'gen-1',
      manifest: pluginManifestSchema.parse({ ...manifestInput, id })
    },
    'installed',
    { projectGrants: { [pluginKey]: [PROJECT, FOLDER] } }
  )
  if ('error' in plugin) {
    throw new Error(plugin.error)
  }
  return plugin
}

function callsAs(plugin: ReturnType<typeof libraryPlugin>, workflows: PluginWorkflows) {
  const call = workflows.bind(plugin)
  const inspect = async (reference: FileReference, projectKey = PROJECT) =>
    fileReferenceInspectResult.parse(
      await call('fileReferences.inspect', { projectKey, references: [reference] })
    ).results[0]!
  return {
    inspect,
    pick: async (input: Record<string, unknown> = {}) =>
      fileReferencePickResult.parse(
        await call('fileReferences.pick', {
          projectKey: PROJECT,
          operationId: 'pick-1',
          item: 'file',
          ...input
        })
      ),
    open: async (reference: FileReference, projectKey = PROJECT) =>
      fileReferenceOpenResult.parse(await call('fileReferences.open', { projectKey, reference }))
  }
}

/** A project with two checkouts, a plain folder, another project, and a place outside them all. */
async function fileHost() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-files-')))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const at = (name: string) => join(directory, name)
  await writeTree(at('main'), { 'src/app.ts': TEXT, 'docs/plan.md': 'plan\n' })
  await writeTree(at('sibling'), { 'src/app.ts': TEXT })
  await writeTree(at('notes'), { 'plan.md': 'notes plan\n' })
  await writeTree(at('other'), { 'secret-plan.md': 'other project\n' })
  await writeTree(at('outside'), { 'brief.pdf': 'brief\n' })

  const workspaces = new Map<string, ResolvedSnapshotWorkspace>([
    [MAIN, { kind: 'git', path: at('main'), remote: false }],
    [SIBLING, { kind: 'git', path: at('sibling'), remote: false }],
    [FOLDER, { kind: 'folder', path: at('notes'), remote: false }],
    ['worktree:other', { kind: 'git', path: at('other'), remote: false }]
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
    'lab.library': [PROJECT, FOLDER],
    'lab.rival': [PROJECT, FOLDER]
  }
  const desktop = {
    choose: vi.fn<(item: 'file' | 'folder') => Promise<string | null>>(async () => null),
    openFile: vi.fn(async (_workspaceId: string, _path: string, _line?: number) => {}),
    openFolder: vi.fn((_workspaceId: string, _path: string) => {}),
    openDiff: vi.fn(),
    showExternal: vi.fn((_path: string) => {})
  }
  const port: FileReferencesPort = {
    resolveWorkspace: async (workspaceId) => workspaces.get(workspaceId) ?? null,
    handles: externalFileHandles(at('profile/file-reference-key')),
    sightings: fileSightings(at('profile/file-reference-key')),
    citations: sourceCitationSeals(at('profile/file-reference-key')),
    desktop
  }
  const workflows = new PluginWorkflows(
    at('profile'),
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
  const plugin = libraryPlugin('library')
  const rival = libraryPlugin('rival')
  workflows.reconcile([plugin, rival])
  return {
    directory,
    at,
    workspaces,
    catalog,
    grants,
    desktop,
    port,
    library: callsAs(plugin, workflows),
    rival: callsAs(rival, workflows)
  }
}

const inProject = (path: string, more: object = {}): FileReference => ({
  place: { kind: 'project', path },
  ...more
})
const inCheckout = (path: string, more: object = {}, workspaceId = MAIN): FileReference => ({
  place: { kind: 'workspace', workspaceId, path },
  ...more
})

let host: Awaited<ReturnType<typeof fileHost>>
beforeEach(async () => {
  host = await fileHost()
})

async function pickExternal(name: string, item: 'file' | 'folder'): Promise<FileReference> {
  host.desktop.choose.mockResolvedValueOnce(host.at(name))
  const picked = await host.library.pick({ operationId: `pick-${name.replace(/\W/g, '-')}`, item })
  if (picked.status !== 'picked') {
    throw new Error(picked.status)
  }
  expect(JSON.stringify(picked)).not.toContain(host.directory)
  return { place: picked.place, item: picked.item }
}

it.each([
  [
    'a contract version this host lacks',
    { requires: { ...manifestInput.requires, fileReferences: 2 } },
    'unsupported_contract: fileReferences@2'
  ],
  [
    'the contract without its permission',
    { capabilities: [{ kind: 'projects:read' }] },
    'fileReferences requires'
  ]
])('refuses a manifest with %s', (_name, change, message) => {
  const parsed = pluginManifestSchema.safeParse({ ...manifestInput, ...change })
  expect(parsed.error?.issues.map((issue) => issue.message).join('\n')).toContain(message)
})

it('checks and opens a file, a range and a folder in their own checkout', async () => {
  const { library, desktop, at } = host
  const range = await library.inspect(inCheckout('src/app.ts', { lines: { start: 2, end: 3 } }))
  expect(range).toMatchObject({
    state: 'available',
    item: 'file',
    lines: { start: 2, end: 3 },
    workspaces: [{ workspaceId: MAIN, name: 'main' }]
  })
  expect(JSON.stringify(range)).not.toMatch(/two|three/)

  expect(await library.open(inCheckout('src/app.ts', { lines: range.lines }))).toMatchObject({
    opened: true
  })
  expect(desktop.openFile).toHaveBeenLastCalledWith(MAIN, 'src/app.ts', 2)
  expect(await library.open(inCheckout('docs', { item: 'folder' }))).toMatchObject({ opened: true })
  expect(desktop.openFolder).toHaveBeenLastCalledWith(MAIN, at('main/docs'))
  const plan: FileReference = { place: { kind: 'project', path: 'plan.md' }, item: 'file' }
  expect(await library.open(plan, FOLDER)).toMatchObject({ opened: true })
  expect(desktop.openFile).toHaveBeenLastCalledWith(FOLDER, 'plan.md', undefined)
})

it('asks which checkout to use until only one has the path', async () => {
  const { library, desktop, workspaces, catalog } = host
  const app = inProject('src/app.ts', { item: 'file' })
  expect(await library.open(app)).toEqual({
    opened: false,
    result: {
      state: 'ambiguous',
      item: 'file',
      workspaces: [
        { workspaceId: MAIN, name: 'main' },
        { workspaceId: SIBLING, name: 'sibling' }
      ]
    }
  })
  expect(desktop.openFile).not.toHaveBeenCalled()

  const exact = inCheckout('src/app.ts', { item: 'file' })
  catalog.worktrees = catalog.worktrees.filter(({ id }) => id !== 'main')
  workspaces.delete(MAIN)
  expect(await library.inspect(exact)).toEqual({ state: 'missing', reason: 'workspace' })
  expect(await library.open(app)).toMatchObject({ opened: true })
  expect(desktop.openFile).toHaveBeenLastCalledWith(SIBLING, 'src/app.ts', undefined)
})

it('never looks up a remote checkout on this computer, even at a path that exists here', async () => {
  const { library, desktop, workspaces, at } = host
  workspaces.set(MAIN, { kind: 'git', path: at('main'), remote: true })
  const remote = { state: 'unsupported', reason: 'remote' }
  expect(await library.open(inCheckout('src/app.ts'))).toEqual({ opened: false, result: remote })
  expect(await library.inspect(inProject('docs/plan.md'))).toEqual(remote)
  expect(desktop.openFile).not.toHaveBeenCalled()
})

it('refuses a path that leaves the checkout and follows a link that stays inside', async () => {
  const { library, desktop, at } = host
  await symlink(at('other'), at('main/elsewhere'))
  await symlink(at('main/docs'), at('main/handbook'))
  await writeTree(at('main'), { '.git/config': 'secret\n' })
  await symlink(at('main/.git'), at('main/metadata'))
  for (const path of ['../other/secret-plan.md', '.git/config', 'docs/../../other']) {
    expect(await library.inspect(inCheckout(path)), path).toEqual({ state: 'missing' })
  }
  for (const path of ['elsewhere/secret-plan.md', 'elsewhere', 'metadata/config']) {
    expect(await library.open(inCheckout(path)), path).toEqual({
      opened: false,
      result: { state: 'changed', reason: 'outside' }
    })
  }
  expect(await library.open(inCheckout('handbook/plan.md'))).toMatchObject({ opened: true })
  expect(desktop.openFile.mock.calls).toEqual([[MAIN, 'docs/plan.md', undefined]])
})

it('tells an edited range and a replaced item from a missing one', async () => {
  const { library, desktop, at } = host
  const { lines } = await library.inspect(inCheckout('src/app.ts', { lines: { start: 2, end: 3 } }))
  const range = inCheckout('src/app.ts', { item: 'file', lines })
  await writeTree(at('main'), { 'src/app.ts': 'one\ntwo\nthree\nedited after the range\n' })
  expect(await library.inspect(range)).toMatchObject({ state: 'available' })

  await writeTree(at('main'), { 'src/app.ts': 'one\nTWO\nthree\n' })
  const edited = await library.open(range)
  expect(edited).toMatchObject({ opened: true, result: { state: 'changed', reason: 'lines' } })
  expect(edited.result.lines?.digest).not.toBe(lines?.digest)
  expect(desktop.openFile).toHaveBeenLastCalledWith(MAIN, 'src/app.ts', 2)

  await writeTree(at('main'), { 'src/app.ts': 'one\n' })
  const cut = await library.inspect(range)
  expect(cut).toMatchObject({ state: 'changed', reason: 'lines' })
  expect(cut.lines).toBeUndefined()

  await rm(at('main/src/app.ts'))
  expect(await library.inspect(range)).toEqual({ state: 'missing' })
  await mkdir(at('main/src/app.ts'))
  expect(await library.inspect(range)).toMatchObject({
    state: 'changed',
    reason: 'replaced',
    item: 'folder'
  })
})

it('keeps a file that is too large to compare, but not lines of it', async () => {
  const { library, at } = host
  await writeTree(at('main'), { 'big.log': 'line\n'.repeat(300_000) })
  expect(await library.inspect(inCheckout('big.log', { item: 'file' }))).toMatchObject({
    state: 'available'
  })
  expect(await library.open(inCheckout('big.log', { lines: { start: 1, end: 2 } }))).toEqual({
    opened: false,
    result: { state: 'unsupported', reason: 'too_large' }
  })
})

it('keeps a file that may hold secrets, but gives away nothing about its lines', async () => {
  const { library, at } = host
  await writeTree(at('main'), { '.env': 'PIN=1234\n', '.env.example': 'PIN=\n' })
  await symlink('.env', at('main/settings.txt'))
  const lines = { start: 1, end: 1 }
  for (const path of ['.env', 'settings.txt']) {
    expect(await library.open(inCheckout(path, { item: 'file' }))).toMatchObject({ opened: true })
    expect(await library.inspect(inCheckout(path, { lines }))).toEqual({
      state: 'unsupported',
      reason: 'secret'
    })
  }
  expect(await library.inspect(inCheckout('.env.example', { lines }))).toMatchObject({
    state: 'available',
    lines
  })
})

it('calls an ejected disk offline, not missing', async () => {
  const { library, workspaces } = host
  const path = '/Volumes/quirky-test-disk-that-is-not-there/service'
  workspaces.set(MAIN, { kind: 'git', path, remote: false })
  expect(await library.inspect(inCheckout('src/app.ts'))).toEqual({ state: 'offline' })
  // Still in the project, but nothing says where it is.
  workspaces.delete(MAIN)
  expect(await library.inspect(inCheckout('src/app.ts'))).toEqual({ state: 'offline' })
})

it('places a picked item in the project, or keeps one outside it by handle', async () => {
  const { library, desktop, at } = host
  desktop.choose.mockResolvedValueOnce(at('sibling/src'))
  expect(await library.pick({ item: 'folder' })).toEqual({
    status: 'picked',
    item: 'folder',
    name: 'sibling',
    place: { kind: 'workspace', workspaceId: SIBLING, path: 'src' }
  })
  expect(desktop.choose).toHaveBeenLastCalledWith('folder')

  const brief = await pickExternal('outside/brief.pdf', 'file')
  expect(brief.place.kind).toBe('external')
  expect(await library.inspect(brief)).toMatchObject({ state: 'available', item: 'file' })
  await library.open(brief)
  expect(desktop.showExternal).toHaveBeenLastCalledWith(at('outside/brief.pdf'))
  // Another project's checkout is outside this one, and picking it again is the same item.
  const other = await pickExternal('other', 'folder')
  expect(other.place.kind).toBe('external')
  desktop.choose.mockResolvedValueOnce(at('other'))
  expect(await library.pick({ operationId: 'again', item: 'folder' })).toMatchObject({
    place: other.place
  })
})

it('stops trusting an item outside the project once another one takes its place', async () => {
  const { library, desktop, at } = host
  const replaced = { opened: false, result: { state: 'changed', reason: 'replaced' } }
  const folder = await pickExternal('outside', 'folder')
  const file = await pickExternal('outside/brief.pdf', 'file')

  await writeFile(at('outside/new.pdf'), 'saved again\n')
  await rename(at('outside/new.pdf'), at('outside/brief.pdf'))
  expect(await library.inspect(file)).toMatchObject({ state: 'available' })
  await rm(at('outside/brief.pdf'))
  expect(await library.inspect(file)).toEqual({ state: 'missing' })
  await symlink(at('other/secret-plan.md'), at('outside/brief.pdf'))
  expect(await library.open(file)).toEqual(replaced)

  await rename(at('outside'), at('moved'))
  await mkdir(at('outside'))
  expect(await library.open(folder)).toEqual(replaced)
  expect(desktop.showExternal).not.toHaveBeenCalled()
})

it('only honors a handle for the plugin and project it was made for', async () => {
  const { library, rival } = host
  const brief = await pickExternal('outside/brief.pdf', 'file')
  const missing = { state: 'missing' }
  expect(await rival.inspect(brief)).toEqual(missing)
  expect(await library.inspect(brief, FOLDER)).toEqual(missing)
  expect(await library.inspect({ place: { kind: 'external', handle: 'made-up' } })).toEqual(missing)
})

it('takes neither a citation nor a sighting for a picked item, nor a citation for a sighting', async () => {
  const { library, port } = host
  const owner = { pluginKey: 'lab.library', projectKey: PROJECT }
  const citation = await port.citations.issue(owner, {
    citation: {
      workspaceId: MAIN,
      path: 'docs/plan.md',
      contentDigest: 'a'.repeat(64),
      lines: { start: 1, end: 1 },
      revision: { tree: 'working' }
    },
    linesDigest: 'b'.repeat(64)
  })
  const plan = inCheckout('docs/plan.md', { item: 'file' })
  const { seen = '' } = await library.inspect(plan)
  expect(seen).not.toBe('')
  for (const handle of [citation, seen]) {
    expect(await library.inspect({ place: { kind: 'external', handle } })).toEqual({
      state: 'missing'
    })
  }
  expect(await library.inspect({ ...plan, known: citation })).toEqual(await library.inspect(plan))
})

it('hides another project behind the same answer as a checkout that never existed', async () => {
  const { library } = host
  const foreign = await library.inspect(inCheckout('secret-plan.md', {}, 'worktree:other'))
  expect(foreign).toEqual(await library.inspect(inCheckout('x', {}, 'worktree:never')))
})

it('stops at once when the grant is withdrawn, even while the dialog is open', async () => {
  const { library, desktop, grants, at } = host
  const dialog = Promise.withResolvers<string | null>()
  desktop.choose.mockReturnValueOnce(dialog.promise)
  const picking = library.pick()
  await vi.waitFor(() => expect(desktop.choose).toHaveBeenCalled())
  grants['lab.library'] = [FOLDER]
  dialog.resolve(at('main/src/app.ts'))
  await expect(picking).rejects.toThrow(/^scope_denied$/)
  await expect(library.inspect(inCheckout('src/app.ts'))).rejects.toThrow(/^scope_denied$/)
  await expect(library.open(inCheckout('src/app.ts'))).rejects.toThrow(/^scope_denied$/)
  expect(desktop.openFile).not.toHaveBeenCalled()
})

it('gives up on a chosen item when a workspace never answers', async () => {
  const { library, desktop, port, at } = host
  desktop.choose.mockResolvedValueOnce(at('outside/brief.pdf'))
  const resolving = Promise.withResolvers<void>()
  port.resolveWorkspace = () => {
    resolving.resolve()
    return new Promise(() => {})
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const picking = library.pick()
  await resolving.promise
  await vi.advanceTimersByTimeAsync(5000)
  expect(await picking).toEqual({ status: 'unavailable' })
})

it('calls a file offline within 8 seconds when its disk never answers', async () => {
  const { library, port } = host
  const resolving = Promise.withResolvers<void>()
  port.resolveWorkspace = () => {
    resolving.resolve()
    return new Promise(() => {})
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const inspecting = library.inspect(inCheckout('src/app.ts'))
  await resolving.promise
  await vi.advanceTimersByTimeAsync(8000)
  expect(await inspecting).toEqual({ state: 'offline' })
})

it('answers while a slow dialog is open and hands over the choice when asked again', async () => {
  const { library, desktop, at } = host
  const dialog = Promise.withResolvers<string | null>()
  desktop.choose.mockReturnValueOnce(dialog.promise)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const first = library.pick()
  await vi.waitFor(() => expect(desktop.choose).toHaveBeenCalled())
  await vi.advanceTimersByTimeAsync(20_000)
  expect(await first).toEqual({ status: 'choosing' })
  expect(await library.pick({ operationId: 'pick-2' })).toEqual({ status: 'busy' })
  vi.useRealTimers()

  dialog.resolve(at('main/src/app.ts'))
  const picked = { status: 'picked', place: { workspaceId: MAIN, path: 'src/app.ts' } }
  expect(await library.pick()).toMatchObject(picked)
  // The reply can be lost, so the same request gets the same answer without a second dialog.
  expect(await library.pick()).toMatchObject(picked)
  expect(desktop.choose).toHaveBeenCalledOnce()
})

it('checks references without a window but neither picks nor opens there', async () => {
  const { library, port } = host
  delete port.desktop
  expect(await library.pick()).toEqual({ status: 'unsupported' })
  expect(await library.open(inCheckout('src/app.ts'))).toEqual({
    opened: false,
    result: { state: 'unsupported' }
  })
  expect(await library.inspect(inCheckout('src/app.ts'))).toMatchObject({ state: 'available' })
})

it('never passes on an error that names a path', async () => {
  const { library, desktop, at } = host
  desktop.openFile.mockRejectedValueOnce(new Error(`EACCES: ${at('main/src/app.ts')}`))
  const answer = await library.open(inCheckout('src/app.ts'))
  expect(answer).toMatchObject({ opened: false, result: { state: 'available' } })
  expect(JSON.stringify(answer)).not.toMatch(new RegExp(`EACCES|${host.directory}`))
})

/** The reference a plugin keeps once an inspection has seen the item. */
async function sighted(reference: FileReference, projectKey = PROJECT): Promise<FileReference> {
  const { state, seen, lines } = await host.library.inspect(reference, projectKey)
  expect(state).toBe('available')
  expect(seen).toEqual(expect.any(String))
  return { ...reference, known: seen, ...(lines ? { lines } : {}) }
}

const commit = (root: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: root,
    stdio: 'pipe'
  })
function repository(root: string) {
  commit(root, 'init', '--initial-branch=main')
  commit(root, 'add', '--all')
  commit(root, 'commit', '--message=First')
}

it('follows the item itself through a rename, never a new file at its old path', async () => {
  const { library, at } = host
  repository(at('main'))
  const plan = await sighted(inCheckout('docs/plan.md', { item: 'file' }))
  const lines = await sighted(inCheckout('src/app.ts', { lines: { start: 2, end: 3 } }))
  const docs = await sighted(inCheckout('docs', { item: 'folder' }))
  expect(await library.inspect(plan)).toMatchObject({ state: 'available' })

  await mkdir(at('main/archive'))
  await rename(at('main/docs/plan.md'), at('main/archive/plan.md'))
  await rename(at('main/src/app.ts'), at('main/archive/app.ts'))
  const gone = await library.inspect(plan)
  expect(gone).toMatchObject({
    state: 'missing',
    moved: { workspaceId: MAIN, path: 'archive/plan.md', state: 'available' }
  })
  const followed = inCheckout('archive/plan.md', { item: 'file', known: gone.moved?.seen })
  expect(await library.inspect(followed)).toMatchObject({ state: 'available' })
  expect(await library.inspect(lines)).toMatchObject({
    state: 'missing',
    moved: { path: 'archive/app.ts', state: 'available', lines: lines.lines }
  })

  // The same name and even the same text do not make a new file the one that was saved.
  await writeTree(at('main'), { 'docs/plan.md': 'another plan\n', 'archive/plan.md': 'edited\n' })
  expect(await library.inspect(plan)).toMatchObject({
    state: 'changed',
    reason: 'replaced',
    item: 'file',
    moved: { path: 'archive/plan.md', state: 'changed', reason: 'edited' }
  })
  expect(await library.open(plan)).toMatchObject({ opened: false, result: { reason: 'replaced' } })
  expect(host.desktop.openFile).not.toHaveBeenCalled()
  await rm(at('main/archive/plan.md'))
  const unsure = await library.inspect(plan)
  expect(unsure).toMatchObject({ state: 'changed', reason: 'rewritten' })
  expect(unsure.moved).toBeUndefined()

  await rename(at('main/docs'), at('main/handbook'))
  expect(await library.inspect(docs)).toMatchObject({ moved: { path: 'handbook' } })
})

it('does not look for an item that left its workspace, or choose between two of them', async () => {
  const { library, at } = host
  const notes: FileReference = { place: { kind: 'project', path: 'plan.md' }, item: 'file' }
  const kept = await sighted(notes, FOLDER)
  await mkdir(at('notes/2025/done'), { recursive: true })
  await rename(at('notes/plan.md'), at('notes/2025/done/plan.md'))
  expect(await library.inspect(kept, FOLDER)).toMatchObject({
    moved: { workspaceId: FOLDER, path: '2025/done/plan.md' }
  })
  await link(at('notes/2025/done/plan.md'), at('notes/copy.md'))
  expect(await library.inspect(kept, FOLDER)).toEqual({ state: 'missing' })
  await rm(at('notes/copy.md'))
  await rename(at('notes/2025/done/plan.md'), at('sibling/plan.md'))
  expect(await library.inspect(kept, FOLDER)).toEqual({ state: 'missing' })
})

it('says that another branch explains a file that differs or is gone', async () => {
  const { library, at } = host
  repository(at('main'))
  const plan = await sighted(inCheckout('docs/plan.md', { item: 'file' }))
  const app = await sighted(inCheckout('src/app.ts', { item: 'file' }))
  commit(at('main'), 'switch', '--create', 'next')
  await rm(at('main/docs/plan.md'))
  await rm(at('main/src/app.ts'))
  await writeTree(at('main'), { 'src/app.ts': 'rewritten\n' })
  commit(at('main'), 'commit', '--all', '--message=Second')
  expect(await library.inspect(plan)).toEqual({ state: 'missing', reason: 'branch' })
  expect(await library.inspect(app)).toMatchObject({ state: 'changed', reason: 'branch' })
  commit(at('main'), 'switch', 'main')
  expect(await library.inspect(plan)).toMatchObject({ state: 'available' })
  expect(await library.inspect(app)).toMatchObject({ state: 'available' })
})

it('says that a file that may hold secrets changed or moved, but gives no digest of it', async () => {
  const { library, at } = host
  await writeTree(at('main'), { '.env': 'PIN=1234\n' })
  await writeTree(at('outside'), { 'deploy.pem': '1234\n' })
  repository(at('main'))
  await symlink('.env', at('main/settings.txt'))
  const outside = await pickExternal('outside/deploy.pem', 'file')
  for (const reference of [inCheckout('.env'), inCheckout('settings.txt'), outside]) {
    expect(await library.inspect(reference)).not.toHaveProperty('revision')
  }
  const env = await sighted(inCheckout('.env', { item: 'file' }))
  await writeTree(at('main'), { '.env': 'PIN=9999\n' })
  const edited = await library.inspect(env)
  expect(edited).toMatchObject({ state: 'changed', reason: 'edited' })
  expect(edited).not.toHaveProperty('revision')
  await rename(at('main/.env'), at('main/.env.local'))
  const { moved } = await library.inspect(env)
  expect(moved).toMatchObject({ path: '.env.local', state: 'changed', reason: 'edited' })
  expect(moved).not.toHaveProperty('revision')
})

it('never says whether another file equals one that may hold secrets', async () => {
  const { library, at } = host
  await writeTree(at('main'), {
    '.env': 'PIN=1234\n',
    'right.txt': 'PIN=1234\n',
    'wrong.txt': 'PIN=9999\n'
  })
  const saw = async (path: string) => (await sighted(inCheckout(path, { item: 'file' }))).known
  const compare = async (path: string, known?: string) => {
    const { seen: _seen, ...answer } = await library.inspect(
      inCheckout(path, { item: 'file', known })
    )
    return answer
  }
  const [right, wrong, env] = [await saw('right.txt'), await saw('wrong.txt'), await saw('.env')]
  await rm(at('main/right.txt'))
  await rm(at('main/wrong.txt'))
  expect(await compare('.env', right)).toMatchObject({ state: 'changed' })
  expect(await compare('.env', right)).toEqual(await compare('.env', wrong))

  await writeTree(at('main'), { 'right.txt': 'PIN=1234\n' })
  expect(await compare('right.txt', env)).toMatchObject({ state: 'changed' })
  expect(await compare('.env', env)).toMatchObject({ state: 'available' })
})

it('compares contents with what was seen, and ignores a note made for someone else', async () => {
  const { library, rival, at } = host
  const plan = await sighted(inCheckout('docs/plan.md', { item: 'file' }))
  const theirs = (await rival.inspect(inCheckout('docs/plan.md'))).seen
  await writeTree(at('main'), { 'docs/plan.md': 'step two\n' })
  const edited = await library.inspect(plan)
  expect(edited).toMatchObject({ state: 'changed', reason: 'edited' })
  expect(await library.open(plan)).toMatchObject({ opened: true, result: { reason: 'edited' } })
  expect(JSON.stringify(edited)).not.toMatch(/step two/)
  for (const known of [theirs, 'made-up']) {
    expect(await library.inspect({ ...plan, known })).toMatchObject({ state: 'available' })
  }
  // Saved again with the same text, as many editors do.
  await writeFile(at('main/docs/draft'), 'plan\n')
  await rename(at('main/docs/draft'), at('main/docs/plan.md'))
  expect(await library.inspect(plan)).toMatchObject({ state: 'available' })
  await writeFile(at('main/docs/draft'), 'plan, again\n')
  await rename(at('main/docs/draft'), at('main/docs/plan.md'))
  expect(await library.inspect(plan)).toMatchObject({ state: 'changed', reason: 'rewritten' })
})
