import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_MODULE_ABI,
  LOCAL_MODULE_FONT_WORKER_ID,
  type LocalModuleBuild,
  type LocalModuleBuildInput,
  type LocalModuleCompiledEntry,
  type LocalModuleGraph,
  type LocalModuleImport,
  type LocalModuleSnapshot
} from '../../shared/local-modules/artifacts'
import type {
  LocalModuleBindingStatus,
  LocalModuleCommand,
  LocalModuleResult
} from '../../shared/local-modules/control'
import { localModuleArtifactResponse } from './artifact-store'
import type { LocalModuleBuildHost } from './build-host'
import { createLocalModuleCoordinator, type LocalModuleCoordinatorOptions } from './coordinator'
import * as selection from './selection'
import * as router from './worker-router'

const boundary = vi.hoisted(() => ({
  buildHost: vi.fn<() => LocalModuleBuildHost>(),
  stage: vi.fn<typeof router.stageWorkers>(),
  resetWorkers: vi.fn(),
  workerFailure: vi.fn<typeof router.setWorkerFailureHandler>()
}))

vi.mock('./build-host', async () => {
  const { LocalModuleRootLostError, verifyLocalModuleRoot } =
    await vi.importActual<typeof selection>('./selection')
  return { createBuildHost: boundary.buildHost, LocalModuleRootLostError, verifyLocalModuleRoot }
})

vi.mock('./worker-router', async (importOriginal) => ({
  ...(await importOriginal<typeof router>()),
  stageWorkers: boundary.stage,
  resetWorkers: boundary.resetWorkers,
  setWorkerFailureHandler: boundary.workerFailure
}))

const A = 'src/renderer/src/module-tests/A.tsx'
const B = 'src/renderer/src/module-tests/B.tsx'
const C = 'src/renderer/src/module-tests/C.tsx'
const FUTURE = 'src/renderer/src/module-tests/future/Shared.tsx'
const FUTURE_DIRECTORY = 'src/renderer/src/module-tests/future/'

let directory: string
let cleanups: (() => void)[]

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  boundary.buildHost.mockReset()
  boundary.stage.mockReset()
  boundary.resetWorkers.mockReset()
  boundary.workerFailure.mockReset()
  boundary.stage.mockImplementation(async () => ({ commit: vi.fn(), discard: vi.fn() }))
  directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-local-module-coordinator-')))
  cleanups = []
})

afterEach(async () => {
  for (const cleanup of cleanups) {
    cleanup()
  }
  vi.useRealTimers()
  await rm(directory, { recursive: true, force: true })
})

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function source(label: string): string {
  return `export const value = ${JSON.stringify(label)};`
}

async function put(root: string, id: string, text: string): Promise<void> {
  const path = join(root, id)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

function bindingId(result: LocalModuleResult): string {
  if (!result.bindingId) {
    throw new Error(result.status.error ?? 'Expected an attached binding')
  }
  return result.bindingId
}

function binding(result: LocalModuleResult, id: string): LocalModuleBindingStatus | undefined {
  return result.status.bindings.find((entry) => entry.id === id)
}

function moduleIn(snapshot: LocalModuleSnapshot, id: string) {
  return snapshot.modules.find((entry) => entry.id === id)
}

function fixture(
  approve: LocalModuleCoordinatorOptions['approve'] = async () => true,
  onWatch?: (root: string) => void
) {
  const watched = new Map<
    string,
    { root: string; changed: () => void; lost: (error: Error) => void }
  >()
  const requests: LocalModuleBuildInput[] = []
  const imports = new Map<string, LocalModuleImport[]>()
  const exports = new Map<string, string[]>()
  const graph: LocalModuleGraph = {
    abi: LOCAL_MODULE_ABI,
    packages: {},
    modules: {}
  }
  for (const id of [A, B, C, FUTURE, LOCAL_MODULE_FONT_WORKER_ID]) {
    const worker = id === LOCAL_MODULE_FONT_WORKER_ID
    graph.modules[id] = {
      id,
      digest: digest(source('installed')),
      imports: [],
      exports: worker ? ['run'] : ['value'],
      kind: worker ? 'worker' : 'component'
    }
  }
  const { buildHost } = boundary
  const gates = new Map<
    string,
    {
      started: PromiseWithResolvers<LocalModuleBuildInput>
      release: PromiseWithResolvers<void>
    }
  >()
  buildHost.mockReturnValue({
    graph,
    installedResourceIds: new Set(),
    async build(input): Promise<LocalModuleBuild> {
      requests.push(input)
      const modules = Object.entries(input.sources).map<LocalModuleCompiledEntry>(([id, text]) => {
        if (text === 'syntax error') {
          throw new Error(`Syntax error in ${id}`)
        }
        const edges = imports.get(id) ?? []
        const worker = id === LOCAL_MODULE_FONT_WORKER_ID
        const body = worker
          ? `module.exports.run = (fonts) => [...fonts, ${JSON.stringify(text)}];`
          : `globalThis.__quirkyLocalModules.define(${JSON.stringify(id)},${JSON.stringify(edges)},()=>{${JSON.stringify(text)}});`
        return {
          id,
          digest: digest(text),
          body,
          hash: digest(body),
          kind: worker ? 'worker' : 'component',
          imports: edges,
          exports: exports.get(id) ?? (worker ? ['run'] : ['value'])
        }
      })
      for (const text of Object.values(input.sources)) {
        const gate = gates.get(text)
        if (gate) {
          gates.delete(text)
          gate.started.resolve(input)
          await gate.release.promise
        }
      }
      const { bindingId: id, epoch, sequence, baseRevision } = input
      return { bindingId: id, epoch, sequence, baseRevision, modules }
    },
    watch(root, id, changed, lost) {
      onWatch?.(root)
      watched.set(id, { root, changed, lost })
      return () => {
        watched.delete(id)
      }
    },
    readInstalledArtifact: () => undefined,
    readStylesMetadata: () => undefined,
    dispose: () => watched.clear()
  })
  const connected = new Set<number>()
  const publications: LocalModuleSnapshot[] = []
  let publication = Promise.withResolvers<LocalModuleSnapshot>()
  const recover = vi.fn<(windowId?: number) => void>()
  const coordinator = createLocalModuleCoordinator({
    instance: 'fixture',
    enabled: () => true,
    available: () => true,
    mode: async () => {},
    approve,
    publish(snapshot) {
      publications.push(snapshot)
      publication.resolve(snapshot)
      publication = Promise.withResolvers<LocalModuleSnapshot>()
    },
    windows: () => [...connected].map((id) => ({ id, entry: 'index' })),
    recover
  })
  cleanups.push(coordinator.dispose)
  return {
    ...coordinator,
    requests,
    watched,
    imports,
    exports,
    publications,
    recover,
    offered: () => publication.promise,
    connect(id: number) {
      connected.add(id)
      return coordinator.snapshot(id)
    },
    close(id: number) {
      connected.delete(id)
      coordinator.disconnect(id)
    },
    async attach(root: string, selection: string, text?: string) {
      if (text !== undefined) {
        await put(root, selection, text)
      }
      return await coordinator.command({ action: 'attach', root, selection })
    },
    hold(text: string) {
      const started = Promise.withResolvers<LocalModuleBuildInput>()
      const release = Promise.withResolvers<void>()
      gates.set(text, { started, release })
      return { started: started.promise, release: () => release.resolve() }
    },
    async save(root: string, id: string, text: string) {
      await put(root, id, text)
      for (const registration of watched.values()) {
        if (registration.root === root) {
          registration.changed()
        }
      }
      await vi.advanceTimersByTimeAsync(50)
    },
    lost(root: string) {
      for (const registration of watched.values()) {
        if (registration.root === root) {
          registration.lost(new selection.LocalModuleRootLostError(root))
        }
      }
    }
  }
}

function visible(url: string, windowId: number): boolean {
  return localModuleArtifactResponse(url, false, 'null', windowId) instanceof Response
}

describe('local module coordinator', () => {
  it('previews metadata without reading source and invalidates approval synchronously on reset', async () => {
    const asked = Promise.withResolvers<void>()
    const grant = Promise.withResolvers<boolean>()
    const root = join(directory, 'source')
    const h = fixture(() => {
      asked.resolve()
      return grant.promise
    })
    await put(root, A, '\0')
    const preview = await h.command({ action: 'preview', root, selection: A })
    expect(preview.preview?.moduleIds).toEqual([A])
    expect(preview.status.error).toBeUndefined()
    const pending = h.attach(root, A)
    await asked.promise
    expect(h.watched.size).toBe(0)
    expect(h.requests).toEqual([])

    const reset = h.command({ action: 'reset' })
    grant.resolve(true)
    await reset
    expect((await pending).status.error).toMatch(/invalidated/i)
    expect(h.snapshot().modules).toEqual([])
    expect(h.watched.size).toBe(0)
  })

  it('reads the latest edit made during watcher registration in the first build', async () => {
    const root = join(directory, 'source')
    let edited = false
    const h = fixture(undefined, (watchedRoot) => {
      if (edited) {
        return
      }
      edited = true
      writeFileSync(join(watchedRoot, A), source('edited-during-watch'))
    })
    await put(root, A, source('before'))
    const result = await h.attach(root, A)
    expect(result.status.error).toBeUndefined()
    expect(binding(result, bindingId(result))?.state).toBe('active')
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0]?.sources[A]).toBe(source('edited-during-watch'))
    expect(moduleIn(h.snapshot(), A)?.digest).toBe(digest(source('edited-during-watch')))
  })

  it('deduplicates canonical selection, requires explicit observed replacement, and preserves live code on compile failure', async () => {
    const a = join(directory, 'left')
    const b = join(directory, 'right')
    const h = fixture()
    const id = bindingId(await h.attach(a, A, source('left')))
    const original = h.snapshot()
    expect(bindingId(await h.attach(a, `./${A}`))).toBe(id)
    expect(h.snapshot()).toEqual(original)

    await put(b, A, 'syntax error')
    const conflict = await h.command({ action: 'preview', root: b, selection: A })
    expect(conflict.preview?.conflicts).toEqual([{ moduleId: A, bindingId: id }])
    expect((await h.attach(b, A)).status.error).toContain(id)
    expect(
      (
        await h.command({
          action: 'attach',
          root: b,
          selection: A,
          replaceId: id,
          expectedRevision: 0
        })
      ).status.error
    ).toMatch(/revision changed/i)

    const replace: LocalModuleCommand = {
      action: 'attach',
      root: b,
      selection: A,
      replaceId: id,
      expectedRevision: original.revision
    }
    const failed = await h.command(replace)
    expect(failed.status.error).toMatch(/syntax error/i)
    expect(binding(failed, id)).toMatchObject({ root: a, activeRevision: original.revision })
    expect(h.snapshot()).toEqual(original)
    await put(b, A, source('right'))
    const replaced = await h.command(replace)
    expect(binding(replaced, id)).toMatchObject({ root: b, activeRevision: original.revision + 1 })
    expect(moduleIn(h.snapshot(), A)?.digest).toBe(digest(source('right')))
    expect([...h.watched.values()].map(({ root }) => root)).toEqual([b])
  })

  it('reports a failed first build on repeated attach until a fixed save activates the binding', async () => {
    const root = join(directory, 'left')
    const h = fixture()
    const failed = await h.attach(root, A, 'syntax error')
    const id = bindingId(failed)
    expect(failed.status.error).toMatch(/syntax error/i)
    expect(binding(failed, id)?.diagnostics?.[0]?.message).toMatch(/syntax error/i)
    expect(h.snapshot().modules).toEqual([])

    const repeated = await h.attach(root, A)
    expect(repeated.bindingId).toBe(id)
    expect(repeated.status.error).toMatch(/syntax error/i)
    expect(binding(repeated, id)?.diagnostics?.[0]?.message).toMatch(/syntax error/i)
    expect(h.snapshot().modules).toEqual([])

    const recovered = h.offered()
    await h.save(root, A, source('fixed'))
    expect(moduleIn(await recovered, A)?.digest).toBe(digest(source('fixed')))

    const attached = await h.attach(root, A)
    expect(attached.status.error).toBeUndefined()
    expect(bindingId(attached)).toBe(id)
    expect(binding(attached, id)).toMatchObject({ state: 'active' })
    expect(moduleIn(h.snapshot(), A)?.digest).toBe(digest(source('fixed')))
  })

  it('does not replace against a revision that changed while the native grant was pending', async () => {
    const a = join(directory, 'left')
    const b = join(directory, 'replacement')
    const c = join(directory, 'peer')
    const asked = Promise.withResolvers<void>()
    const grant = Promise.withResolvers<boolean>()
    const h = fixture(async (root) => {
      if (root === b) {
        asked.resolve()
        return await grant.promise
      }
      return true
    })
    const id = bindingId(await h.attach(a, A, source('original')))
    const expectedRevision = h.snapshot().revision
    await put(b, A, source('replacement'))
    const pending = h.command({
      action: 'attach',
      root: b,
      selection: A,
      replaceId: id,
      expectedRevision
    })
    await asked.promise
    await h.attach(c, C, source('peer advanced'))
    grant.resolve(true)

    expect((await pending).status.error).toMatch(/revision changed/i)
    expect(moduleIn(h.snapshot(), A)?.digest).toBe(digest(source('original')))
    expect(moduleIn(h.snapshot(), C)?.digest).toBe(digest(source('peer advanced')))
    expect([...h.watched.values()].map(({ root }) => root)).not.toContain(b)
  })

  it('does not let a later creation steal an already claimed module', async () => {
    const a = join(directory, 'directory')
    const b = join(directory, 'file')
    await mkdir(join(a, FUTURE_DIRECTORY), { recursive: true })
    const h = fixture()
    const empty = bindingId(await h.attach(a, FUTURE_DIRECTORY))
    const owner = bindingId(await h.attach(b, FUTURE, source('owner')))
    await put(a, FUTURE, source('conflict'))
    await h.command({ action: 'rollback', id: empty })
    const refused = await h.command({ action: 'resume', id: empty })
    expect(refused.status.error).toContain(owner)
    expect(binding(refused, empty)?.diagnostics?.[0]?.moduleId).toBe(FUTURE)
    expect(moduleIn(h.snapshot(), FUTURE)?.bindingId).toBe(owner)
    expect(moduleIn(h.snapshot(), FUTURE)?.digest).toBe(digest(source('owner')))

    await h.command({ action: 'detach', id: owner })
    const accepted = h.offered()
    await vi.advanceTimersByTimeAsync(50)
    expect(moduleIn(await accepted, FUTURE)?.bindingId).toBe(empty)
  })

  it('rebases disjoint saves and drops superseded completions and completions after detach', async () => {
    const a = join(directory, 'left')
    const b = join(directory, 'right')
    const h = fixture()
    const left = bindingId(await h.attach(a, A, source('a1')))
    bindingId(await h.attach(b, B, source('b1')))
    const old = h.hold(source('a2'))
    await h.save(a, A, source('a2'))
    const oldInput = await old.started
    const latestBuild = h.hold(source('a3'))
    await h.save(a, A, source('a3'))
    const latestInput = await latestBuild.started
    expect(latestInput.baseRevision).toBe(oldInput.baseRevision)
    const update = h.offered()
    await h.save(b, B, source('b2'))
    const peer = await update
    expect(peer.revision).toBeGreaterThan(latestInput.baseRevision)
    const latest = h.offered()
    latestBuild.release()
    const composed = await latest
    expect(h.requests.filter((input) => input.sources[A] === source('a3'))).toHaveLength(1)
    expect(moduleIn(composed, A)?.digest).toBe(digest(source('a3')))
    expect(moduleIn(composed, B)?.digest).toBe(digest(source('b2')))

    const detached = h.hold(source('a4'))
    await h.save(a, A, source('a4'))
    await detached.started
    await h.command({ action: 'detach', id: left })
    detached.release()
    old.release()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.snapshot().modules.map(({ id }) => id)).toEqual([B])
    expect(
      h.publications
        .slice(h.publications.indexOf(composed))
        .map((snapshot) => moduleIn(snapshot, A)?.digest)
    ).toEqual([digest(source('a3')), undefined])
  })

  it('rebuilds an in-flight importer whose normalized peer dependency changed', async () => {
    const a = join(directory, 'left')
    const b = join(directory, 'right')
    const h = fixture()
    await h.attach(b, B, source('b1'))
    h.imports.set(A, [{ spec: './B', key: B.slice(0, -4), names: ['value'] }])
    const gate = h.hold(source('a1'))
    const pending = h.attach(a, A, source('a1'))
    const first = await gate.started
    const updated = h.offered()
    await h.save(b, B, source('b2'))
    const peer = await updated
    gate.release()
    bindingId(await pending)
    expect(
      h.requests
        .filter((input) => input.bindingId === first.bindingId)
        .map((input) => input.baseRevision)
    ).toEqual([first.baseRevision, peer.revision])
    expect(moduleIn(h.snapshot(), A)?.imports?.[0]?.key).toBe(B)
    expect(moduleIn(h.snapshot(), B)?.digest).toBe(digest(source('b2')))
  })

  it('rechecks a same-size edit after compilation even when no watch event has arrived yet', async () => {
    const root = join(directory, 'left')
    const old = source('a1')
    const next = source('a2')
    const h = fixture()
    const gate = h.hold(old)
    const attaching = h.attach(root, A, old)
    await gate.started
    await put(root, A, next)
    const saveTime = new Date(2000, 0, 1)
    await utimes(join(root, A), saveTime, saveTime)
    gate.release()
    bindingId(await attaching)
    expect(h.publications).toHaveLength(1)
    expect(moduleIn(h.snapshot(), A)?.digest).toBe(digest(next))
  })

  it('retries a failed link after a new peer supplies its runtime export', async () => {
    const a = join(directory, 'left')
    const b = join(directory, 'right')
    const h = fixture()
    h.imports.set(A, [{ spec: './B', key: B.slice(0, -4), names: ['extra'] }])
    const refused = await h.attach(a, A, source('needs export'))
    const dependent = bindingId(refused)
    expect(binding(refused, dependent)?.diagnostics?.[0]?.importChain).toEqual([A, B])
    expect(h.snapshot().modules).toEqual([])

    h.exports.set(B, ['value', 'extra'])
    await h.attach(b, B, source('supplies export'))
    const retried = h.offered()
    await vi.advanceTimersByTimeAsync(50)
    const composed = await retried
    expect(moduleIn(composed, A)?.bindingId).toBe(dependent)
    expect(moduleIn(composed, B)).toBeDefined()
  })

  it('refuses an incompatible rollback and offers a cascade that retains unrelated bindings', async () => {
    const a = join(directory, 'left')
    const b = join(directory, 'right')
    const c = join(directory, 'independent')
    const h = fixture()
    const provider = bindingId(await h.attach(b, B, source('b1')))
    h.exports.set(B, ['value', 'extra'])
    const newProvider = h.offered()
    await h.save(b, B, source('b2'))
    await newProvider
    h.imports.set(A, [{ spec: './B', key: B, names: ['extra'] }])
    const dependent = bindingId(await h.attach(a, A, source('a1')))
    const independent = bindingId(await h.attach(c, C, source('c1')))
    const before = h.snapshot()

    expect((await h.command({ action: 'rollback', id: provider })).status.error).toContain('extra')
    const refusal = await h.command({ action: 'detach', id: provider })
    expect(refusal.blockers).toEqual([dependent])
    expect(refusal.status.error).toContain(B)
    expect(h.snapshot()).toEqual(before)
    const cascaded = await h.command({ action: 'detach', id: provider, cascade: true })
    expect(h.snapshot().modules.map(({ id }) => id)).toEqual([C])
    expect(binding(cascaded, independent)?.state).toBe('active')
    expect(moduleIn(h.snapshot(), C)?.bindingId).toBe(independent)
    expect(moduleIn(h.snapshot(), C)?.digest).toBe(digest(source('c1')))
  })

  it('pins the previous generation, ignores saves while paused, and resumes from current bytes', async () => {
    const a = join(directory, 'left')
    const h = fixture()
    const id = bindingId(await h.attach(a, A, source('a1')))
    const update = h.offered()
    await h.save(a, A, source('a2'))
    await update
    const rolled = await h.command({ action: 'rollback', id })
    expect(binding(rolled, id)?.state).toBe('paused')
    expect(moduleIn(h.snapshot(), A)?.digest).toBe(digest(source('a1')))
    const pinned = h.snapshot()
    await h.save(a, A, source('a3'))
    expect(h.snapshot()).toEqual(pinned)
    const resumed = h.offered()
    await h.command({ action: 'resume', id })
    expect(moduleIn(await resumed, A)?.digest).toBe(digest(source('a3')))
  })

  it('keeps the pinned good implementation through a syntax failure while a peer advances', async () => {
    const a = join(directory, 'left')
    const b = join(directory, 'right')
    const h = fixture()
    const id = bindingId(await h.attach(a, A, source('good')))
    const prior = h.offered()
    await h.save(a, A, source('second good'))
    await prior
    await h.command({ action: 'rollback', id })
    await put(a, A, 'syntax error')
    const [failed, peer] = await Promise.all([
      h.command({ action: 'resume', id }),
      h.attach(b, B, source('peer'))
    ])
    expect(binding(failed, id)?.diagnostics?.[0]?.message).toMatch(/syntax error/i)
    expect(moduleIn(h.snapshot(), A)?.digest).toBe(digest(source('good')))
    expect(moduleIn(h.snapshot(), B)?.bindingId).toBe(bindingId(peer))

    const recovered = h.offered()
    await h.save(a, A, source('fixed'))
    expect(moduleIn(await recovered, A)?.digest).toBe(digest(source('fixed')))
    expect(moduleIn(h.snapshot(), B)?.digest).toBe(digest(source('peer')))
  })

  it('revokes a replaced directory identity without discarding an independent peer', async () => {
    const a = join(directory, 'left')
    const b = join(directory, 'right')
    const h = fixture()
    const id = bindingId(await h.attach(a, A, source('old directory')))
    await h.attach(b, B, source('peer'))
    const held = h.hold(source('pending old directory'))
    await h.save(a, A, source('pending old directory'))
    await held.started
    await rename(a, join(directory, 'moved'))
    await put(a, A, source('unapproved new directory'))
    const revoked = h.offered()
    h.lost(a)
    expect((await revoked).modules.map(({ id: moduleId }) => moduleId)).toEqual([B])
    held.release()
    const result = await h.command({ action: 'status' })
    expect(binding(result, id)?.diagnostics?.[0]?.message).toMatch(/identity|disappeared/i)
    expect((await h.command({ action: 'resume', id })).status.error).toMatch(/no approved/i)
    expect(bindingId(await h.attach(a, A))).not.toBe(id)
  })

  it('compensates an attributed renderer failure without undoing a disjoint binding', async () => {
    const a = join(directory, 'left')
    const b = join(directory, 'right')
    const h = fixture()
    h.connect(10)
    const id = bindingId(await h.attach(a, A, source('good')))
    const accepted = h.snapshot().revision
    h.acknowledge(10, { revision: accepted })
    await h.attach(b, B, source('peer'))
    h.connect(20)
    const update = h.offered()
    await h.save(a, A, source('bad in React'))
    const failed = await update
    const compensation = h.offered()
    h.acknowledge(10, { revision: failed.revision, failedId: A, error: 'Hook signatures changed' })
    const restored = await compensation
    expect(moduleIn(restored, A)?.digest).toBe(digest(source('good')))
    expect(moduleIn(restored, B)?.digest).toBe(digest(source('peer')))
    const lagging = await h.command({ action: 'status' })
    expect(binding(lagging, id)).toMatchObject({ state: 'paused', diagnostics: [{ moduleId: A }] })
    expect(lagging.status.windows).toEqual([
      expect.objectContaining({
        id: 10,
        activeRevision: accepted,
        pendingRevision: restored.revision
      }),
      expect.objectContaining({
        id: 20,
        activeRevision: undefined,
        pendingRevision: restored.revision
      })
    ])
    h.acknowledge(10, { revision: restored.revision })
    expect((await h.command({ action: 'status' })).status.windows[0]).toMatchObject({
      activeRevision: restored.revision,
      pendingRevision: undefined
    })
  })

  it('quarantines the currently routed worker generation without exposing worker code to a window', async () => {
    const h = fixture()
    const root = join(directory, 'worker')
    const worker = LOCAL_MODULE_FONT_WORKER_ID
    const id = bindingId(await h.attach(root, worker, source('worker1')))
    await h.attach(join(directory, 'renderer'), A, source('independent view'))
    const next = h.offered()
    await h.save(root, worker, source('worker2'))
    const current = await next
    const workerHash = boundary.stage.mock.lastCall?.[0].find(
      (module) => module.id === worker
    )?.hash
    const crash = boundary.workerFailure.mock.lastCall?.[0]
    if (!workerHash || !crash) {
      throw new Error('Expected an active worker generation and failure route')
    }
    expect(current.modules.map(({ id: moduleId }) => moduleId)).toEqual([A])
    crash(new router.LocalModuleWorkerError(worker, 'Exited'), digest('stale worker'))
    expect(h.snapshot()).toEqual(current)

    const compensated = h.offered()
    crash(new router.LocalModuleWorkerError(worker, 'Exited'), workerHash)
    const restored = await compensated
    expect(restored.modules).toEqual(current.modules)
    expect(binding(await h.command({ action: 'status' }), id)).toMatchObject({
      state: 'paused',
      diagnostics: [{ moduleId: worker }]
    })
  })

  it('discards a worker generation that completes staging after reset', async () => {
    const h = fixture()
    const worker = LOCAL_MODULE_FONT_WORKER_ID
    const started = Promise.withResolvers<void>()
    const prepared = Promise.withResolvers<{ commit(): void; discard(): void }>()
    const discarded = Promise.withResolvers<void>()
    const commit = vi.fn()
    boundary.stage.mockImplementationOnce(() => {
      started.resolve()
      return prepared.promise
    })
    const attaching = h.attach(join(directory, 'worker'), worker, source('pending worker'))
    await started.promise
    await h.command({ action: 'reset' })
    prepared.resolve({ commit, discard: () => discarded.resolve() })
    await discarded.promise
    expect((await attaching).status.error).toMatch(/reset/i)
    expect(commit).not.toHaveBeenCalled()
    expect((await h.command({ action: 'status' })).status.bindings).toEqual([])
    expect(h.publications).toEqual([])
  })

  it('keeps deferred windows independent and releases old leases on installed fallback or disconnect', async () => {
    const h = fixture()
    h.connect(10)
    h.connect(20)
    await h.attach(join(directory, 'left'), A, source('requires capability'))
    const snapshot = h.snapshot()
    const url = moduleIn(snapshot, A)?.url
    if (!url) {
      throw new Error('Expected a renderer artifact')
    }
    h.acknowledge(10, { revision: snapshot.revision })
    h.acknowledge(20, { revision: snapshot.revision })
    h.acknowledge(10, {
      revision: snapshot.revision,
      error: 'Older remote',
      deferred: true,
      installed: true
    })
    const deferred = await h.command({ action: 'status' })
    expect(deferred.status.windows).toEqual([
      expect.objectContaining({
        id: 10,
        activeRevision: 0,
        pendingRevision: snapshot.revision,
        error: 'Older remote'
      }),
      expect.objectContaining({
        id: 20,
        activeRevision: snapshot.revision,
        pendingRevision: undefined
      })
    ])
    expect(h.snapshot()).toEqual(snapshot)
    expect(localModuleArtifactResponse(url, false, 'null', 10)).toBe('artifact-unleased')
    expect(visible(url, 20)).toBe(true)

    h.connect(10)
    h.acknowledge(10, { revision: snapshot.revision })
    expect((await h.command({ action: 'status' })).status.windows[0]).toMatchObject({
      activeRevision: snapshot.revision,
      pendingRevision: undefined,
      error: undefined
    })
    h.close(20)
    expect(visible(url, 20)).toBe(false)
    await h.command({ action: 'reset' })
    expect(visible(url, 10)).toBe(true)
    h.acknowledge(10, { revision: h.snapshot().revision })
    expect(visible(url, 10)).toBe(false)
  })

  it('resets trusted code synchronously and uses native recovery on ambiguous failure', async () => {
    const h = fixture()
    h.connect(10)
    h.acknowledge(10, { revision: h.snapshot().revision })
    await h.attach(join(directory, 'left'), A, source('a1'))
    await h.attach(join(directory, 'right'), B, source('b1'))
    const suspect = h.snapshot().revision
    h.acknowledge(10, { revision: suspect, error: 'An unidentified renderer evaluation failed' })
    expect(h.snapshot().modules).toEqual([])
    expect(h.snapshot().revision).toBeGreaterThan(suspect)
    expect(h.watched.size).toBe(0)
    expect(h.recover).toHaveBeenCalledWith(10)
  })
})
