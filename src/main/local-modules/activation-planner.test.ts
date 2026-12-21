import { describe, expect, it } from 'vitest'
import {
  allowedRoutes,
  staleActivationReason,
  type LocalModuleActivationGroup,
  type LocalModuleActivationPlan
} from '../../shared/local-modules/activation-plan'
import {
  LOCAL_MODULE_ABI,
  type LocalModuleBuild,
  type LocalModuleCompiledEntry,
  type LocalModuleEntry,
  type LocalModuleGraph,
  type LocalModuleImport
} from '../../shared/local-modules/artifacts'
import { explainModule, moduleTarget, planActivation } from './activation-planner'

const SRC = 'src/renderer/src/'
const INSTALLED_DIGEST = 'a'.repeat(64)
const PATCH_DIGEST = 'b'.repeat(64)
const SIGNATURE_BEFORE = 'c'.repeat(64)
const SIGNATURE_AFTER = 'd'.repeat(64)

function edge(key: string): LocalModuleImport {
  return { spec: key, key, names: ['value'] }
}

function installed(
  id: string,
  kind: LocalModuleEntry['kind'],
  importing: string[] = [],
  metadata: Partial<LocalModuleEntry> = {}
): LocalModuleEntry {
  return {
    id,
    digest: INSTALLED_DIGEST,
    kind,
    imports: importing.map(edge),
    exports: ['value'],
    ...metadata
  }
}

function graphOf(entries: LocalModuleEntry[]): LocalModuleGraph {
  return {
    abi: LOCAL_MODULE_ABI,
    modules: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
    packages: {}
  }
}

/** An edited copy of an installed module, carrying a new digest unless told otherwise. */
function edited(
  graph: LocalModuleGraph,
  id: string,
  metadata: Partial<LocalModuleCompiledEntry> = {}
): LocalModuleCompiledEntry {
  const base = graph.modules[id]
  if (!base) {
    throw new Error(`${id} is not installed in the fixture graph`)
  }
  return { ...base, digest: PATCH_DIGEST, body: '', hash: PATCH_DIGEST, ...metadata }
}

function buildOf(modules: LocalModuleCompiledEntry[], bindingId = 'one'): LocalModuleBuild {
  return { bindingId, modules, epoch: 0, sequence: 0, baseRevision: 0 }
}

function plan(
  graph: LocalModuleGraph,
  modules: LocalModuleCompiledEntry[],
  { revision = 0, epoch = 0 }: { revision?: number; epoch?: number } = {}
): LocalModuleActivationPlan {
  const build = buildOf(modules)
  return planActivation({
    graph,
    revision,
    versions: new Map([[build.bindingId, { build, epoch }]]),
    active: new Map()
  })
}

function only(result: LocalModuleActivationPlan): LocalModuleActivationGroup {
  expect(result.groups).toHaveLength(1)
  const [group] = result.groups
  if (!group) {
    throw new Error('Expected one group')
  }
  return group
}

const MAIN = `${SRC}main.tsx`
const STORE = `${SRC}store/index.ts`
const SLICE = `${SRC}store/slice.ts`
const PAGE = `${SRC}Page.tsx`
const PANEL = `${SRC}Panel.tsx`
const LEAF = `${SRC}Leaf.tsx`

describe('activation planning', () => {
  it('refreshes an edit reachable only through components without asking for consent', () => {
    const graph = graphOf([
      installed(MAIN, 'root', [PAGE], { reason: 'renders the app' }),
      installed(PAGE, 'component', [PANEL]),
      installed(PANEL, 'component', [LEAF]),
      installed(LEAF, 'component')
    ])
    const result = plan(graph, [edited(graph, LEAF)])
    expect(result).toMatchObject({ action: 'refresh', automatic: true, consent: [] })
    expect(only(result)).toMatchObject({ moduleIds: [LEAF], action: 'refresh', chains: [] })
    expect(allowedRoutes(result)).toEqual([])
  })

  it('reloads the windows that evaluate a helper imported by store creation, naming the chain root first', () => {
    const graph = graphOf([
      installed(MAIN, 'root', [STORE]),
      installed(STORE, 'root', [SLICE], { reason: 'creates the store', line: 7 }),
      installed(SLICE, 'helper')
    ])
    const result = plan(graph, [edited(graph, SLICE)])
    const group = only(result)
    expect(result).toMatchObject({
      action: 'reload-windows',
      automatic: false,
      consent: ['reset-state', 'reload-windows']
    })
    expect(group.chain).toEqual([STORE, SLICE])
    expect(group.chains).toEqual([[STORE, SLICE]])
    expect(group.windows).toEqual(['index'])
    expect(group.reason).toContain(STORE)
    expect(group.reason).toContain('creates the store')
    expect(group.alternatives).toEqual(['isolated-build'])
    expect(allowedRoutes(result)).toEqual(['reload-windows', 'isolated-build'])
  })

  it('remounts a component whose hook signature changed and offers heavier routes as alternatives', () => {
    const family = (signature: string) => [{ name: 'Panel', signature }]
    const graph = graphOf([
      installed(PANEL, 'component', [], { families: family(SIGNATURE_BEFORE) })
    ])
    const changed = plan(graph, [edited(graph, PANEL, { families: family(SIGNATURE_AFTER) })])
    expect(changed).toMatchObject({ action: 'remount', automatic: false, consent: ['reset-state'] })
    expect(only(changed)).toMatchObject({
      action: 'remount',
      alternatives: ['reload-windows', 'isolated-build'],
      stateAtRisk: ['component-state', 'unsaved-draft']
    })
    expect(allowedRoutes(changed)).toEqual(['remount', 'reload-windows', 'isolated-build'])

    const same = plan(graph, [edited(graph, PANEL, { families: family(SIGNATURE_BEFORE) })])
    expect(same).toMatchObject({ action: 'refresh', automatic: true })
  })

  it('remounts a force-reset component even when its hook signature is unchanged', () => {
    const family = (signature: string) => [{ name: 'Page', signature, forceReset: true }]
    const graph = graphOf([
      installed(PAGE, 'component', [], { families: family(SIGNATURE_BEFORE) })
    ])
    const result = plan(graph, [edited(graph, PAGE, { families: family(SIGNATURE_BEFORE) })])
    expect(result).toMatchObject({ action: 'remount', automatic: false, consent: ['reset-state'] })
    expect(only(result)).toMatchObject({
      action: 'remount',
      moduleIds: [PAGE],
      alternatives: ['reload-windows', 'isolated-build'],
      stateAtRisk: ['component-state', 'unsaved-draft']
    })
    expect(allowedRoutes(result)).toEqual(['remount', 'reload-windows', 'isolated-build'])
  })

  it('reloads the windows for a helper changed under a force-reset component, naming PAGE first', () => {
    const helper = `${SRC}page-helper.ts`
    const graph = graphOf([
      installed(PAGE, 'component', [helper], {
        families: [{ name: 'Page', signature: SIGNATURE_BEFORE, forceReset: true }]
      }),
      installed(helper, 'helper')
    ])
    const result = plan(graph, [edited(graph, helper)])
    const group = only(result)
    expect(result).toMatchObject({
      action: 'reload-windows',
      automatic: false,
      consent: ['reset-state', 'reload-windows']
    })
    expect(group.moduleIds).toEqual([helper])
    expect(group.chain).toEqual([PAGE, helper])
    expect(group.chains).toEqual([[PAGE, helper]])
    expect(allowedRoutes(result)).toEqual(['reload-windows', 'isolated-build'])
  })

  it('sends main-process files to an isolated build and routes only installed workers to a service replacement', () => {
    const mainFile = 'src/main/menu.ts'
    const worker = `${SRC}workers/font-list.worker.ts`
    const unrouted = `${SRC}workers/other.worker.ts`
    const graph = graphOf([
      installed(mainFile, 'helper'),
      installed(worker, 'worker', [], { exports: ['run'] })
    ])
    expect(moduleTarget(mainFile)).toBe('main')
    expect(moduleTarget(unrouted)).toBe('worker')

    const main = plan(graph, [edited(graph, mainFile)])
    expect(main).toMatchObject({ action: 'isolated-build', consent: ['privileged-code'] })
    expect(only(main).chain).toEqual([mainFile])

    const service = plan(graph, [edited(graph, worker)])
    expect(service).toMatchObject({ action: 'replace-service', consent: ['privileged-code'] })
    expect(only(service)).toMatchObject({
      services: [worker],
      stateAtRisk: ['worker-request'],
      alternatives: ['isolated-build']
    })

    const added: LocalModuleCompiledEntry = {
      ...installed(unrouted, 'worker'),
      digest: PATCH_DIGEST,
      body: '',
      hash: PATCH_DIGEST
    }
    const notRouted = plan(graph, [added])
    expect(notRouted.action).toBe('isolated-build')
    expect(only(notRouted).services).toEqual([])
  })

  it('groups changed modules that import each other under the most disruptive action and keeps unrelated edits apart', () => {
    const importer = `${SRC}Importer.tsx`
    const dependency = `${SRC}Dependency.tsx`
    const unrelated = `${SRC}Unrelated.tsx`
    const family = (signature: string) => [{ name: 'Dependency', signature }]
    const graph = graphOf([
      installed(importer, 'component', [dependency]),
      installed(dependency, 'component', [], { families: family(SIGNATURE_BEFORE) }),
      installed(unrelated, 'component')
    ])
    const result = plan(graph, [
      edited(graph, importer),
      edited(graph, dependency, { families: family(SIGNATURE_AFTER) }),
      edited(graph, unrelated)
    ])
    expect(result.action).toBe('remount')
    expect(result.groups.map(({ moduleIds, action }) => ({ moduleIds, action }))).toEqual([
      { moduleIds: [dependency, importer].sort(), action: 'remount' },
      { moduleIds: [unrelated], action: 'refresh' }
    ])
  })

  it('lists every distinct blocking root, shortest chain first, even across cycles and safe paths', () => {
    const changed = `${SRC}shared/changed.ts`
    const relay = `${SRC}shared/relay.ts`
    const near = `${SRC}boot/near.ts`
    const far = `${SRC}boot/far.ts`
    const safe = `${SRC}Safe.tsx`
    const graph = graphOf([
      installed(changed, 'helper', [relay]),
      installed(relay, 'helper', [changed]),
      installed(near, 'root', [changed]),
      installed(far, 'root', [relay]),
      installed(safe, 'component', [changed])
    ])
    const result = plan(graph, [edited(graph, changed)])
    const group = only(result)
    expect(result.action).toBe('reload-windows')
    expect(group.chains).toEqual([
      [near, changed],
      [far, relay, changed]
    ])
    expect(group.chain).toEqual([near, changed])
    expect(group.chains.flat()).not.toContain(safe)
  })

  describe('plan identity', () => {
    const graph = graphOf([
      installed(MAIN, 'root', [STORE]),
      installed(STORE, 'root', [SLICE]),
      installed(SLICE, 'helper')
    ])
    const base = () => plan(graph, [edited(graph, SLICE)])

    it('is stable for identical input and moves with each pinned fact', () => {
      const first = base()
      expect(base().id).toBe(first.id)
      expect(plan(graph, [edited(graph, SLICE)], { epoch: 1 }).id).not.toBe(first.id)
      expect(plan(graph, [edited(graph, SLICE)], { revision: 1 }).id).not.toBe(first.id)
      expect(plan(graph, [edited(graph, SLICE, { digest: 'e'.repeat(64) })]).id).not.toBe(first.id)
      const other = graphOf([...Object.values(graph.modules), installed(PAGE, 'component')])
      expect(plan(other, [edited(other, SLICE)]).id).not.toBe(first.id)
    })

    it('reports the reason an approved plan no longer matches', () => {
      const approved = base()
      expect(staleActivationReason(approved, base())).toBeUndefined()
      expect(
        staleActivationReason(approved, plan(graph, [edited(graph, SLICE)], { revision: 1 }))
      ).toBe('Another local module change was published.')
      expect(
        staleActivationReason(approved, plan(graph, [edited(graph, SLICE)], { epoch: 1 }))
      ).toBe('Source bytes, ownership or grants changed.')
      expect(
        staleActivationReason(
          approved,
          plan(graph, [edited(graph, SLICE, { digest: 'e'.repeat(64) })])
        )
      ).toBe('Source bytes, ownership or grants changed.')
      const other = graphOf([...Object.values(graph.modules), installed(PAGE, 'component')])
      expect(staleActivationReason(approved, plan(other, [edited(other, SLICE)]))).toBe(
        'The installed build changed.'
      )
      const [group] = approved.groups
      if (!group) {
        throw new Error('Expected a group')
      }
      expect(
        staleActivationReason(approved, {
          ...approved,
          groups: [{ ...group, windows: ['popout'] }]
        })
      ).toBe('The affected modules, windows or state changed.')
      expect(staleActivationReason(approved, { ...approved, id: 'f'.repeat(64) })).toBe(
        'The plan changed.'
      )
    })
  })

  describe('explaining a module', () => {
    const graph = graphOf([
      installed(MAIN, 'root', [STORE]),
      installed(STORE, 'root', [], { reason: 'creates the store', line: 12 })
    ])

    it('reports the installed classification with its reason, line and windows', () => {
      expect(explainModule(graph, STORE)).toMatchObject({
        moduleId: STORE,
        target: 'renderer',
        installed: true,
        kind: 'root',
        reason: 'creates the store',
        line: 12,
        importers: 1,
        action: 'reload-windows',
        chain: [STORE],
        windows: ['index']
      })
    })

    it('reports a path the installed build does not contain as not installed', () => {
      expect(explainModule(graph, `${SRC}missing.ts`)).toMatchObject({
        installed: false,
        action: 'refresh',
        chain: [],
        windows: []
      })
      expect(explainModule(graph, 'src/main/missing.ts')).toMatchObject({
        installed: false,
        target: 'main',
        action: 'isolated-build'
      })
    })
  })
})
