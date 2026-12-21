import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_MODULE_ABI,
  type LocalModuleBuild,
  type LocalModuleCompiledEntry,
  type LocalModuleGraph,
  type LocalModuleSnapshot
} from '../../shared/local-modules/artifacts'
import type {
  LocalModuleBindingStatus,
  LocalModuleResult
} from '../../shared/local-modules/control'
import type {
  ActivationConsent,
  ActivationExecutor,
  ActivationSafetyCheck
} from './activation-executors'
import type { LocalModuleBuildHost } from './build-host'
import { createLocalModuleCoordinator, type LocalModuleCoordinatorOptions } from './coordinator'
import type * as selection from './selection'
import type * as router from './worker-router'

const boundary = vi.hoisted(() => ({
  buildHost: vi.fn<() => LocalModuleBuildHost>(),
  stage: vi.fn<typeof router.stageWorkers>()
}))

vi.mock('./build-host', async () => {
  const { LocalModuleRootLostError, verifyLocalModuleRoot } =
    await vi.importActual<typeof selection>('./selection')
  return { createBuildHost: boundary.buildHost, LocalModuleRootLostError, verifyLocalModuleRoot }
})

vi.mock('./worker-router', async (importOriginal) => ({
  ...(await importOriginal<typeof router>()),
  stageWorkers: boundary.stage,
  resetWorkers: vi.fn(),
  setWorkerFailureHandler: vi.fn()
}))

const MODULES = 'src/renderer/src/module-tests/'
const ROOT = `${MODULES}Root.tsx`
const SHARED = `${MODULES}Shared.tsx`
const COMP = `${MODULES}Comp.tsx`
const PEER = `${MODULES}Peer.tsx`
const SIGNATURE_BEFORE = 'a'.repeat(64)
const SIGNATURE_AFTER = 'b'.repeat(64)

let directory: string
let cleanups: (() => void)[]

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  boundary.buildHost.mockReset()
  boundary.stage.mockReset()
  boundary.stage.mockImplementation(async () => ({ commit: vi.fn(), discard: vi.fn() }))
  directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-local-module-activation-')))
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

/**
 * A coordinator over a fake build host whose installed graph has a protected root importing
 * SHARED (so editing it needs a window reload) and a component with a hook signature (so
 * changing the signature needs a remount).
 */
function fixture(extra: Partial<LocalModuleCoordinatorOptions> = {}) {
  const watched = new Map<string, { root: string; changed: () => void }>()
  const families = new Map([[COMP, SIGNATURE_BEFORE]])
  const installed = digest(source('installed'))
  const graph: LocalModuleGraph = {
    abi: LOCAL_MODULE_ABI,
    packages: {},
    modules: {
      [ROOT]: {
        id: ROOT,
        digest: installed,
        kind: 'root',
        imports: [{ spec: './Shared', key: SHARED, names: ['value'] }],
        exports: ['value']
      },
      [SHARED]: { id: SHARED, digest: installed, kind: 'helper', imports: [], exports: ['value'] },
      [COMP]: {
        id: COMP,
        digest: installed,
        kind: 'component',
        imports: [],
        exports: ['value'],
        families: [{ name: 'Comp', signature: SIGNATURE_BEFORE }]
      },
      [PEER]: { id: PEER, digest: installed, kind: 'component', imports: [], exports: ['value'] }
    }
  }
  boundary.buildHost.mockReturnValue({
    graph,
    installedResourceIds: new Set(),
    async build(input): Promise<LocalModuleBuild> {
      const modules = Object.entries(input.sources).map<LocalModuleCompiledEntry>(([id, text]) => {
        const body = `globalThis.__quirkyLocalModules.define(${JSON.stringify(id)},[],()=>{${JSON.stringify(text)}});`
        const signature = families.get(id)
        return {
          id,
          digest: digest(text),
          body,
          hash: digest(body),
          kind: id === SHARED ? 'helper' : 'component',
          imports: [],
          exports: ['value'],
          ...(signature ? { families: [{ name: 'Comp', signature }] } : {})
        }
      })
      const { bindingId: id, epoch, sequence, baseRevision } = input
      return { bindingId: id, epoch, sequence, baseRevision, modules }
    },
    watch(root, id, changed) {
      watched.set(id, { root, changed })
      return () => {
        watched.delete(id)
      }
    },
    readInstalledArtifact: () => undefined,
    readStylesMetadata: () => undefined,
    dispose: () => watched.clear()
  })
  const publications: LocalModuleSnapshot[] = []
  let publication = Promise.withResolvers<LocalModuleSnapshot>()
  const coordinator = createLocalModuleCoordinator({
    instance: 'fixture',
    enabled: () => true,
    available: () => true,
    mode: async () => {},
    approve: async () => true,
    publish(snapshot) {
      publications.push(snapshot)
      publication.resolve(snapshot)
      publication = Promise.withResolvers<LocalModuleSnapshot>()
    },
    windows: () => [{ id: 1, entry: 'index' }],
    recover: vi.fn(),
    ...extra
  })
  cleanups.push(coordinator.dispose)
  return {
    ...coordinator,
    families,
    publications,
    offered: () => publication.promise,
    async attach(root: string, id: string, text: string) {
      await put(root, id, text)
      return await coordinator.command({ action: 'attach', root, selection: id })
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
    async staged(id: string) {
      return await vi.waitFor(async () => {
        const plan = binding(await coordinator.command({ action: 'status' }), id)?.plan
        if (!plan) {
          throw new Error('The change is not staged yet')
        }
        return plan
      })
    }
  }
}

type Harness = ReturnType<typeof fixture>

/** Attaches COMP with its installed hook signature, then saves a changed one so it stages a remount. */
async function stageRemount(h: Harness) {
  const root = join(directory, 'comp')
  const id = bindingId(await h.attach(root, COMP, source('v1')))
  h.families.set(COMP, SIGNATURE_AFTER)
  await h.save(root, COMP, source('v2'))
  return { id, root, plan: await h.staged(id) }
}

async function advancePeer(h: Harness, label: string): Promise<LocalModuleSnapshot> {
  const root = join(directory, 'peer')
  const update = h.offered()
  if (!h.snapshot().modules.some(({ id }) => id === PEER)) {
    bindingId(await h.attach(root, PEER, source(label)))
  } else {
    await h.save(root, PEER, source(label))
  }
  return await update
}

describe('local module activation through the coordinator', () => {
  it('stages a reload-windows change without activating it and lets peers keep updating', async () => {
    const h = fixture()
    const peer = join(directory, 'peer')
    bindingId(await h.attach(peer, PEER, source('p1')))
    const before = h.snapshot()

    const attached = await h.attach(join(directory, 'shared'), SHARED, source('s1'))
    const id = bindingId(attached)
    const status = binding(attached, id)
    expect(attached.status.error).toBeUndefined()
    expect(status).toMatchObject({
      state: 'active',
      activeRevision: undefined,
      plan: { action: 'reload-windows', automatic: false },
      revisions: { staged: before.revision + 1 }
    })
    expect(status?.diagnostics?.[0]?.message).toContain(status?.plan?.id)
    expect(h.snapshot()).toEqual(before)
    expect(moduleIn(h.snapshot(), SHARED)).toBeUndefined()

    const update = h.offered()
    await h.save(peer, PEER, source('p2'))
    expect(moduleIn(await update, PEER)?.digest).toBe(digest(source('p2')))
    expect(moduleIn(h.snapshot(), SHARED)).toBeUndefined()
  })

  it('refuses a plan that went stale and executes nothing', async () => {
    const consent = vi.fn<ActivationConsent>(async () => true)
    const h = fixture({ consent })
    const { id, plan } = await stageRemount(h)
    await advancePeer(h, 'p1')
    const published = h.publications.length

    const result = await h.command({ action: 'apply', planId: plan.id })
    expect(result.status.error).toMatch(/stale.*Another local module change was published/)
    expect(consent).not.toHaveBeenCalled()
    expect(h.publications).toHaveLength(published)
    expect(binding(await h.command({ action: 'status' }), id)?.plan).toEqual(plan)
  })

  it('refuses an unknown plan ID', async () => {
    const h = fixture({ consent: async () => true })
    const result = await h.command({ action: 'apply', planId: 'f'.repeat(64) })
    expect(result.status.error).toMatch(/No staged plan has that ID/)
  })

  describe('consent and safety', () => {
    it('executes nothing when the human declines', async () => {
      const consent = vi.fn<ActivationConsent>(async () => false)
      const h = fixture({ consent })
      const { plan } = await stageRemount(h)
      const published = h.publications.length

      const result = await h.command({ action: 'apply', planId: plan.id })
      expect(result.status.error).toMatch(/not approved/)
      expect(consent).toHaveBeenCalledTimes(1)
      expect(consent.mock.calls[0]?.[0]).toMatchObject({
        action: 'remount',
        consent: ['reset-state']
      })
      expect(h.publications).toHaveLength(published)
    })

    it('refuses with the blockers a safety check reports before asking for consent', async () => {
      const consent = vi.fn<ActivationConsent>(async () => true)
      const safety = vi.fn<ActivationSafetyCheck>(async () => ['Unsaved draft in window 1'])
      const h = fixture({ consent, safety })
      const { plan } = await stageRemount(h)
      const published = h.publications.length

      const result = await h.command({ action: 'apply', planId: plan.id })
      expect(result.blockers).toEqual(['Unsaved draft in window 1'])
      expect(consent).not.toHaveBeenCalled()
      expect(h.publications).toHaveLength(published)
    })

    it('refuses with the blockers a safety check reports after consent', async () => {
      const consent = vi.fn<ActivationConsent>(async () => true)
      const safety = vi
        .fn<ActivationSafetyCheck>()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(['Editor changed while approving'])
      const h = fixture({ consent, safety })
      const { plan } = await stageRemount(h)
      const published = h.publications.length

      const result = await h.command({ action: 'apply', planId: plan.id })
      expect(consent).toHaveBeenCalledTimes(1)
      expect(result.blockers).toEqual(['Editor changed while approving'])
      expect(h.publications).toHaveLength(published)
    })

    it('refuses when the source changed during approval', async () => {
      const approving = { run: async () => {} }
      const consent = vi.fn<ActivationConsent>(async () => {
        await approving.run()
        return true
      })
      const h = fixture({ consent })
      approving.run = async () => {
        await advancePeer(h, 'p1')
      }
      const { id, plan } = await stageRemount(h)

      const result = await h.command({ action: 'apply', planId: plan.id })
      expect(consent).toHaveBeenCalledTimes(1)
      expect(result.status.error).toMatch(/changed during approval/)
      expect(moduleIn(h.snapshot(), COMP)?.digest).toBe(digest(source('v1')))
      expect(binding(await h.command({ action: 'status' }), id)?.plan).toEqual(plan)
    })

    it('never executes a CLI-originated apply when no consent hook is configured', async () => {
      const h = fixture()
      const { id, plan } = await stageRemount(h)
      const published = h.publications.length

      const result = await h.command({ action: 'apply', planId: plan.id })
      expect(result.status.error).toMatch(/not approved/)
      expect(h.publications).toHaveLength(published)
      expect(moduleIn(h.snapshot(), COMP)?.digest).toBe(digest(source('v1')))
      expect(binding(await h.command({ action: 'status' }), id)?.plan).toEqual(plan)
    })
  })

  describe('routes', () => {
    it('refuses a route the plan does not allow', async () => {
      const replace = vi.fn<ActivationExecutor>(async () => ({ ok: true }))
      const consent = vi.fn<ActivationConsent>(async () => true)
      const h = fixture({ consent, executors: { 'replace-service': replace } })
      const { plan } = await stageRemount(h)

      const result = await h.command({ action: 'apply', planId: plan.id, route: 'replace-service' })
      expect(result.status.error).toMatch(/can only apply through/)
      expect(replace).not.toHaveBeenCalled()
      expect(consent).not.toHaveBeenCalled()
    })

    it('keeps the live version and the staged plan when an executor refuses', async () => {
      const run = vi.fn<ActivationExecutor>(async () => ({ ok: false, reason: 'Window refused' }))
      const h = fixture({ consent: async () => true, executors: { 'reload-windows': run } })
      const id = bindingId(await h.attach(join(directory, 'shared'), SHARED, source('s1')))
      const plan = await h.staged(id)
      const before = h.snapshot()

      const result = await h.command({ action: 'apply', planId: plan.id })
      expect(run).toHaveBeenCalledTimes(1)
      expect(result.status.error).toBe('Window refused')
      expect(h.snapshot()).toEqual(before)
      expect(binding(result, id)).toMatchObject({ activeRevision: undefined, plan })
    })

    it('publishes a remount revision whose snapshot names the modules that may reset', async () => {
      const consent = vi.fn<ActivationConsent>(async () => true)
      const h = fixture({ consent })
      const { id, plan } = await stageRemount(h)
      expect(moduleIn(h.snapshot(), COMP)?.digest).toBe(digest(source('v1')))
      const revision = h.snapshot().revision

      const result = await h.command({ action: 'apply', planId: plan.id })
      expect(result.status.error).toBeUndefined()
      expect(h.snapshot()).toMatchObject({ revision: revision + 1, remount: [COMP] })
      expect(moduleIn(h.snapshot(), COMP)?.digest).toBe(digest(source('v2')))
      expect(binding(result, id)).toMatchObject({
        activeRevision: revision + 1,
        plan: undefined
      })
    })

    it('publishes a boot revision when a reload-windows executor commits with boot entries', async () => {
      const run = vi.fn<ActivationExecutor>(async ({ commit, plan: executing, isCurrent }) => {
        expect(executing.action).toBe('reload-windows')
        expect(isCurrent()).toBe(true)
        return await commit({ bootEntries: ['index'] })
      })
      const consent = vi.fn<ActivationConsent>(async () => true)
      const h = fixture({ consent, executors: { 'reload-windows': run } })
      const id = bindingId(await h.attach(join(directory, 'shared'), SHARED, source('s1')))
      const plan = await h.staged(id)
      const revision = h.snapshot().revision

      const result = await h.command({ action: 'apply', planId: plan.id })
      expect(result.status.error).toBeUndefined()
      expect(consent.mock.calls[0]?.[0].consent).toEqual(['reset-state', 'reload-windows'])
      expect(h.snapshot()).toMatchObject({
        revision: revision + 1,
        boot: { planId: plan.id, entries: ['index'] }
      })
      expect(moduleIn(h.snapshot(), SHARED)?.digest).toBe(digest(source('s1')))
      expect(binding(result, id)).toMatchObject({ activeRevision: revision + 1, plan: undefined })
    })

    it('restores only the candidate binding and its staged plan when its boot fails', async () => {
      let restored: number | undefined
      const run = vi.fn<ActivationExecutor>(async ({ commit }) => {
        const committed = await commit({ bootEntries: ['index'] })
        if (!committed.ok) {
          return committed
        }
        restored = await committed.restore?.('boot threw')
        return { ok: false, reason: 'boot threw' }
      })
      const consent = vi.fn<ActivationConsent>(async () => true)
      const h = fixture({ consent, executors: { 'reload-windows': run } })
      const id = bindingId(await h.attach(join(directory, 'shared'), SHARED, source('s1')))
      const plan = await h.staged(id)
      const revision = h.snapshot().revision

      const result = await h.command({ action: 'apply', planId: plan.id })
      expect(result.status.error).toBe('boot threw')
      expect(restored).toBe(revision + 2)
      expect(moduleIn(h.snapshot(), SHARED)).toBeUndefined()
      // every window that tried the candidate restarts on the restored version
      expect(h.snapshot().boot?.entries).toEqual(['index'])
      expect(h.snapshot().boot?.planId).not.toBe(plan.id)
      const staged = binding(await h.command({ action: 'status' }), id)?.plan
      expect(staged?.groups.flatMap(({ moduleIds }) => moduleIds)).toContain(SHARED)
    })
  })
})
