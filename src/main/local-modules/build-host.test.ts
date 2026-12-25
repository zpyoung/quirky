import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type * as Fs from 'node:fs'
import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_MODULE_ABI,
  type LocalModuleBuildInput,
  type LocalModuleCompiledEntry,
  type LocalModuleEntry,
  type LocalModuleGraph
} from '../../shared/local-modules/artifacts'
import { createBuildHost, LocalModuleRootLostError, type LocalModuleBuildHost } from './build-host'
import { readSources, resolveSelection, type LocalModuleSelection } from './selection'

class Inbox<T> {
  private readonly messages: T[] = []
  private readonly receivers: ((value: T) => void)[] = []

  send(message: T): void {
    const receive = this.receivers.shift()
    if (receive) {
      receive(message)
    } else {
      this.messages.push(message)
    }
  }

  next(): Promise<T> {
    const message = this.messages.shift()
    if (message !== undefined) {
      return Promise.resolve(message)
    }
    const { promise, resolve } = Promise.withResolvers<T>()
    this.receivers.push(resolve)
    return promise
  }
}

class CompilerThread extends EventEmitter {
  readonly requests = new Inbox<LocalModuleBuildInput>()
  terminated = false

  postMessage(input: LocalModuleBuildInput): void {
    this.requests.send(input)
  }

  unref(): this {
    return this
  }

  terminate(): Promise<number> {
    this.terminated = true
    return Promise.resolve(0)
  }

  reply(
    input: LocalModuleBuildInput,
    modules: LocalModuleCompiledEntry[],
    epoch = input.epoch
  ): void {
    this.emit('message', {
      ok: true,
      build: {
        bindingId: input.bindingId,
        epoch,
        sequence: input.sequence,
        baseRevision: input.baseRevision,
        modules
      }
    })
  }
}

type WatchListener = (event: 'rename' | 'change', name: string | null) => void

class SourceWatch extends EventEmitter {
  closed = false

  constructor(readonly emitChange: WatchListener) {
    super()
  }

  close(): void {
    this.closed = true
    this.emit('close')
  }
}

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => install } }))
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof Fs>()),
  watch(path: string, _options: unknown, listener: WatchListener) {
    const watcher = new SourceWatch(listener)
    watches.set(path, watcher)
    return watcher
  }
}))
vi.mock('node:worker_threads', () => ({
  Worker: function () {
    const compiler = new CompilerThread()
    spawned.send(compiler)
    return compiler
  }
}))

const ID = 'src/shared/feature/item.ts'
let directory: string
let install: string
let host: LocalModuleBuildHost
let spawned: Inbox<CompilerThread>
const watches = new Map<string, SourceWatch>()

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-module-build-host-'))
  install = join(directory, 'install')
  spawned = new Inbox()
  host = createBuildHost()
})

afterEach(async () => {
  host.dispose()
  watches.clear()
  vi.useRealTimers()
  await rm(directory, { recursive: true, force: true })
})

async function put(root: string, id: string, content: string | Buffer): Promise<string> {
  const path = join(root, id)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  return path
}

async function installGraph(
  modules: LocalModuleGraph['modules'] = {},
  abi: number = LOCAL_MODULE_ABI
): Promise<void> {
  await put(install, 'out/local-modules/graph.json', JSON.stringify({ abi, modules, packages: {} }))
}

function sha256(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function javascript(source: string, body: string, id = ID): LocalModuleCompiledEntry {
  return {
    id,
    kind: 'helper',
    digest: sha256(source),
    imports: [],
    exports: [],
    body,
    hash: sha256(body)
  }
}

function input(bindingId: string, source: string, sequence = 1): LocalModuleBuildInput {
  return { bindingId, epoch: 1, sequence, baseRevision: 7, sources: { [ID]: source } }
}

async function sourceRoot(name: string): Promise<LocalModuleSelection> {
  const root = join(directory, name)
  await put(root, ID, 'const initial = 0')
  return resolveSelection({ cwd: root, selectors: [ID] })
}

function sourceWatch(root: string): SourceWatch {
  const watcher = watches.get(root)
  if (!watcher) {
    throw new Error(`No source watcher was registered for ${root}`)
  }
  return watcher
}

describe('local module build host', () => {
  it('loads a verified installed graph only when requested and retains its baseline', async () => {
    await installGraph({}, LOCAL_MODULE_ABI + 1)
    expect(() => host.graph).toThrow(/abi/)
    const module: LocalModuleEntry = {
      id: ID,
      digest: sha256('installed'),
      imports: [],
      exports: [],
      kind: 'helper'
    }
    await installGraph({ [ID]: module })
    const graph = host.graph
    expect(graph.modules[ID]?.digest).toBe(sha256('installed'))
    await installGraph({}, LOCAL_MODULE_ABI + 1)
    expect(host.graph).toBe(graph)
  })

  it('drops a superseded save while a different root completes, then builds only the newest save', async () => {
    await installGraph()
    const a = await sourceRoot('a')
    const b = await sourceRoot('b')
    host.watch(a.root, 'a', vi.fn(), vi.fn(), a)
    host.watch(b.root, 'b', vi.fn(), vi.fn(), b)

    const old = host.build(input('a', 'older'), a.root)
    const superseded = expect(old).rejects.toThrow(/superseded/)
    const compilerA = await spawned.next()
    const requestA = await compilerA.requests.next()

    const middle = host.build(input('a', 'intermediate', 2), a.root)
    const middleSuperseded = expect(middle).rejects.toThrow(/superseded/)
    const latest = host.build(input('a', 'latest', 3), a.root)
    await Promise.all([superseded, middleSuperseded])

    const peer = host.build(input('b', 'independent'), b.root)
    const compilerB = await spawned.next()
    compilerB.reply(await compilerB.requests.next(), [javascript('independent', 'peer output')])
    await expect(peer).resolves.toMatchObject({ modules: [{ body: 'peer output' }] })

    compilerA.reply(requestA, [javascript('older', 'obsolete output')])
    const requestLatest = await compilerA.requests.next()
    compilerA.reply(requestLatest, [javascript('latest', 'latest output')])
    await expect(latest).resolves.toMatchObject({
      sequence: 3,
      modules: [{ body: 'latest output' }]
    })
    await expect(host.build(input('a', 'older', 2), a.root)).rejects.toThrow(/superseded/)
  })

  it('rejects a disconnected worker without replay and ignores its replies after a new save', async () => {
    await installGraph()
    const selected = await sourceRoot('checkout')
    host.watch(selected.root, 'a', vi.fn(), vi.fn(), selected)
    const first = host.build(input('a', 'first'), selected.root)
    const failed = expect(first).rejects.toThrow(/compiler disconnected/)
    const old = await spawned.next()
    const firstRequest = await old.requests.next()
    old.emit('exit', 1)
    await failed

    await expect(host.build(input('a', 'first'), selected.root)).rejects.toThrow(/superseded/)
    const fresh = host.build(input('a', 'next', 2), selected.root)
    const active = await spawned.next()
    const freshRequest = await active.requests.next()
    old.reply(firstRequest, [javascript('first', 'stale')])
    active.reply(freshRequest, [javascript('next', 'fresh')])
    await expect(fresh).resolves.toMatchObject({ sequence: 2, modules: [{ body: 'fresh' }] })
  })

  it('revokes outstanding work if a root is silently replaced and does not accept its late reply', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    await installGraph()
    const selected = await sourceRoot('checkout')
    const lost = Promise.withResolvers<Error>()
    host.watch(selected.root, 'a', vi.fn(), lost.resolve, selected)
    const watcher = sourceWatch(selected.root)
    const build = host.build(input('a', 'pending'), selected.root)
    const rejected = expect(build).rejects.toBeInstanceOf(LocalModuleRootLostError)
    const compiler = await spawned.next()
    const pending = await compiler.requests.next()

    await rename(selected.root, join(directory, 'old-root'))
    await put(selected.root, ID, 'different checkout')
    await vi.advanceTimersByTimeAsync(1_000)
    // That tick is skipped if the first check still reads the disk; this moves the clock to the next.
    await vi.waitFor(() => expect(watcher.closed).toBe(true), { timeout: 10_000 })
    await expect(lost.promise).resolves.toBeInstanceOf(LocalModuleRootLostError)
    await rejected
    expect(compiler.terminated).toBe(true)
    compiler.reply(pending, [javascript('pending', 'obsolete output')])
    await expect(host.build(input('a', 'different checkout', 2), selected.root)).rejects.toThrow(
      /no approved source watch/
    )
  })

  it('keeps same-root replacement grants separate and drops a detached grant’s in-flight build', async () => {
    await installGraph()
    const selected = await sourceRoot('checkout')
    const replacementId = 'src/shared/replacement.ts'
    await put(selected.root, replacementId, 'replacement')
    const replacement = await resolveSelection({ cwd: selected.root, selectors: [replacementId] })
    const stop = host.watch(selected.root, 'a-old', vi.fn(), vi.fn(), selected)
    const stopReplacement = host.watch(selected.root, 'a-new', vi.fn(), vi.fn(), replacement)
    const watcher = sourceWatch(selected.root)
    const build = host.build(input('a', 'old'), selected.root, 'a-old')
    const detached = expect(build).rejects.toThrow(/watch stopped/)
    const compiler = await spawned.next()
    const request = await compiler.requests.next()
    stop()
    await detached
    compiler.reply(request, [javascript('old', 'obsolete output')])

    const next = host.build(
      { ...input('a', '', 2), sources: { [replacementId]: 'replacement' } },
      selected.root,
      'a-new'
    )
    compiler.reply(await compiler.requests.next(), [
      javascript('replacement', 'replacement output', replacementId)
    ])
    await expect(next).resolves.toMatchObject({ modules: [{ id: replacementId }] })
    stopReplacement()
    expect(watcher.closed).toBe(true)
    expect(compiler.terminated).toBe(true)
  })

  it('ignores a pending old compiler result after disconnect and reattach to the same root', async () => {
    await installGraph()
    const selected = await sourceRoot('checkout')
    const stop = host.watch(selected.root, 'a', vi.fn(), vi.fn(), selected)
    const oldWatcher = sourceWatch(selected.root)
    const build = host.build(input('a', 'pending old'), selected.root)
    const detached = expect(build).rejects.toThrow(/watch stopped/)
    const oldCompiler = await spawned.next()
    const oldRequest = await oldCompiler.requests.next()

    stop()
    await detached
    expect(oldWatcher.closed).toBe(true)
    expect(oldCompiler.terminated).toBe(true)

    const stopReattached = host.watch(selected.root, 'a', vi.fn(), vi.fn(), selected)
    const reattached = host.build(input('a', 'pending new'), selected.root)
    const newCompiler = await spawned.next()
    const newRequest = await newCompiler.requests.next()
    expect(newCompiler).not.toBe(oldCompiler)
    oldCompiler.reply(oldRequest, [javascript('pending old', 'obsolete output')])
    newCompiler.reply(newRequest, [javascript('pending new', 'reattached output')])
    await expect(reattached).resolves.toMatchObject({
      sequence: 1,
      modules: [{ body: 'reattached output' }]
    })
    stopReattached()
    expect(newCompiler.terminated).toBe(true)
  })

  it('coalesces matching saves and new directories without observing output or unrelated writes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const root = join(directory, 'checkout')
    const file = await put(root, ID, 'old')
    const selected = await resolveSelection({
      cwd: root,
      selectors: ['src/shared/feature/**/*.ts']
    })
    const update = Promise.withResolvers<LocalModuleSelection | undefined>()
    const changed = vi.fn(update.resolve)
    const stop = host.watch(selected.root, 'a', changed, vi.fn(), selected)
    const watcher = sourceWatch(selected.root)

    await put(root, 'out/local-modules/graph.json', '{}')
    await put(root, 'src/shared/unrelated.ts', 'outside the selection')
    watcher.emitChange('rename', 'out/local-modules/graph.json')
    watcher.emitChange('change', 'src/shared/unrelated.ts')
    await vi.advanceTimersByTimeAsync(100)
    expect(changed).not.toHaveBeenCalled()

    await writeFile(file, 'new')
    await utimes(file, 1, 1)
    const added = 'src/shared/feature/nested/new.ts'
    await put(root, added, 'new helper')
    watcher.emitChange('rename', ID)
    watcher.emitChange('change', ID)
    watcher.emitChange('rename', dirname(added))
    await vi.advanceTimersByTimeAsync(100)
    const refreshed = await update.promise
    expect(refreshed?.files.map(({ id }) => id)).toEqual([ID, added])
    expect(changed).toHaveBeenCalledTimes(1)
    await expect(readSources(selected)).rejects.toThrow(/changed since the selection scan/)
    watcher.emitChange('change', ID)
    stop()
    await vi.advanceTimersByTimeAsync(100)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['id', /unauthorized ID/],
    ['digest', /source hash mismatch/],
    ['body', /artifact hash mismatch/],
    ['style', /style hash mismatch/],
    ['version', /wrong build version/],
    ['omission', /omitted a changed source/]
  ])('rejects an unverifiable compiler %s', async (failure, message) => {
    await installGraph()
    const selected = await sourceRoot('checkout')
    host.watch(selected.root, 'a', vi.fn(), vi.fn(), selected)
    const build = host.build(input('a', 'selected source'), selected.root)
    const rejected = expect(build).rejects.toThrow(message)
    const compiler = await spawned.next()
    const request = await compiler.requests.next()
    const entry = javascript('selected source', 'compiled output')
    if (failure === 'id') {
      entry.id = 'src/shared/unrelated.ts'
    } else if (failure === 'digest') {
      entry.digest = sha256('other source')
    } else if (failure === 'body') {
      entry.body = 'corrupt body'
    } else if (failure === 'style') {
      entry.style = { body: 'body {}', hash: sha256('html {}') }
    }
    compiler.reply(request, failure === 'omission' ? [] : [entry], failure === 'version' ? 2 : 1)
    await rejected
  })

  it('allows an unchanged physical source to be omitted when only its loader variant is installed', async () => {
    const variant = `${ID}?worker&url`
    await installGraph({
      [variant]: {
        id: variant,
        digest: sha256('installed worker source'),
        kind: 'worker',
        imports: [],
        exports: ['default']
      }
    })
    const selected = await sourceRoot('checkout')
    host.watch(selected.root, 'a', vi.fn(), vi.fn(), selected)
    const build = host.build(input('a', 'installed worker source'), selected.root)
    const compiler = await spawned.next()
    compiler.reply(await compiler.requests.next(), [])
    await expect(build).resolves.toMatchObject({ modules: [] })
  })

  describe('loader variant outputs', () => {
    const SVG = 'src/shared/feature/icon.svg'

    function variantEntry(
      id: string,
      source: string,
      overrides: Partial<LocalModuleCompiledEntry> = {}
    ): LocalModuleCompiledEntry {
      return { ...javascript(source, 'export default 1', id), ...overrides }
    }

    async function buildWith(
      outputs: (source: string) => LocalModuleCompiledEntry[],
      sources: Record<string, string> = { [ID]: 'const a = 1' }
    ): Promise<unknown> {
      await installGraph()
      const selected = await sourceRoot('variants')
      host.watch(selected.root, 'a', vi.fn(), vi.fn(), selected)
      const request = { ...input('a', 'const a = 1'), sources }
      const build = host.build(request, selected.root)
      const compiler = await spawned.next()
      compiler.reply(await compiler.requests.next(), outputs('const a = 1'))
      return build
    }

    it('accepts several variant outputs of one selected source that carry its digest', async () => {
      await expect(
        buildWith((source) => [
          variantEntry(`${ID}?raw`, source),
          variantEntry(`${ID}?inline&x=1.2`, source)
        ])
      ).resolves.toMatchObject({ modules: [{ id: `${ID}?raw` }, { id: `${ID}?inline&x=1.2` }] })
    })

    it('rejects a variant of a source that was not selected', async () => {
      await expect(buildWith((source) => [variantEntry(`${SVG}?inline`, source)])).rejects.toThrow(
        'unauthorized ID'
      )
    })

    it('rejects a query outside the compiler grammar', async () => {
      await expect(
        buildWith((source) => [variantEntry(`${ID}?raw#frag`, source)])
      ).rejects.toThrow()
    })

    it('rejects an empty query outside the compiler grammar', async () => {
      await expect(buildWith((source) => [variantEntry(`${ID}?`, source)])).rejects.toThrow()
    })

    it('rejects a variant whose digest differs from its physical source', async () => {
      await expect(
        buildWith((source) => [variantEntry(`${ID}?raw`, source, { digest: sha256('other') })])
      ).rejects.toThrow('source hash mismatch')
    })
  })

  it('selects only installed renderer images in resources and validates binary source and installed bytes', async () => {
    const id = 'resources/app-icons/blue.png'
    const base = Buffer.from([0, 90, 249])
    const edit = Buffer.from([1, 2, 255])
    const chunk = 'local-assets/blue.png'
    const module: LocalModuleEntry = {
      id,
      kind: 'asset',
      imports: [],
      exports: [],
      digest: sha256(base),
      chunk
    }
    await installGraph({ [id]: module })
    const installedPath = await put(install, `out/renderer/${chunk}`, base)
    const root = join(directory, 'checkout')
    await put(root, id, edit)
    await put(root, 'resources/app-icons/host.cjs', 'unapproved')
    await put(root, 'resources/app-icons/new.png', base)
    const selected = await resolveSelection({
      cwd: root,
      selectors: ['resources/app-icons/'],
      installedResourceIds: host.installedResourceIds
    })
    const sources = await readSources(selected)
    expect(sources).toEqual({ [id]: edit.toString('base64') })
    expect(host.readInstalledArtifact(id)?.body).toBe(base.toString('base64'))
    await writeFile(installedPath, edit)
    expect(() => host.readInstalledArtifact(id)).toThrow(
      /installed local module artifact hash mismatch/i
    )

    host.watch(selected.root, 'a', vi.fn(), vi.fn(), selected)
    const build = host.build({ ...input('a', ''), sources }, selected.root)
    const compiler = await spawned.next()
    compiler.reply(await compiler.requests.next(), [
      {
        ...module,
        digest: sha256(edit),
        hash: sha256(edit),
        body: edit.toString('base64')
      }
    ])
    await expect(build).resolves.toMatchObject({ modules: [{ id, hash: sha256(edit) }] })
  })
})
