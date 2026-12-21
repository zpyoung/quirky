import { describe, expect, it } from 'vitest'
import {
  LOCAL_MODULE_ABI,
  type LocalModuleBuild,
  type LocalModuleCompiledEntry,
  type LocalModuleEntry,
  type LocalModuleGraph,
  type LocalModuleImport
} from '../../shared/local-modules/artifacts'
import { GraphPlanError, planGraph, previewImpact } from './graph-plan'

const SRC = 'src/renderer/src/'
const BASE_DIGEST = 'a'.repeat(64)
const PATCH_DIGEST = 'b'.repeat(64)

function installed(id: string, metadata: Partial<LocalModuleEntry> = {}): LocalModuleEntry {
  return { id, digest: BASE_DIGEST, kind: 'helper', imports: [], exports: [], ...metadata }
}

function patch(id: string, metadata: Partial<LocalModuleEntry> = {}): LocalModuleCompiledEntry {
  return { ...installed(id, { digest: PATCH_DIGEST, ...metadata }), body: '', hash: PATCH_DIGEST }
}

function baseline(
  entries: LocalModuleEntry[],
  packages: LocalModuleGraph['packages'] = {}
): LocalModuleGraph {
  return {
    abi: LOCAL_MODULE_ABI,
    modules: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
    packages
  }
}

function builds(
  sources: Record<string, LocalModuleCompiledEntry[]>
): Map<string, LocalModuleBuild> {
  const result = new Map<string, LocalModuleBuild>()
  for (const [bindingId, modules] of Object.entries(sources)) {
    result.set(bindingId, { bindingId, modules, epoch: 0, sequence: 0, baseRevision: 0 })
  }
  return result
}

function edge(spec: string, key: string, names: string[]): LocalModuleImport {
  return { spec, key, names }
}

function star(spec: string, key: string): LocalModuleImport {
  return { ...edge(spec, key, ['*']), reexport: true }
}

function forward(spec: string, key: string, imported: string, exported: string): LocalModuleImport {
  return { ...edge(spec, key, [imported]), reexport: true, bindings: [{ imported, exported }] }
}

function refusal(run: () => unknown): GraphPlanError {
  try {
    run()
  } catch (error) {
    if (error instanceof GraphPlanError) {
      return error
    }
    throw error
  }
  throw new Error('Expected a graph refusal')
}

describe('local module graph planning', () => {
  it('links alias and relative imports to another binding and refuses to remove its required export', () => {
    const parent = `${SRC}section/Parent.tsx`
    const child = `${SRC}section/Child.tsx`
    const graph = baseline([
      installed(parent, { kind: 'component' }),
      installed(child, { kind: 'component', exports: ['Child'] })
    ])
    const a = patch(parent, {
      kind: 'component',
      imports: [
        edge('@/section/Child', `${SRC}section/Child`, ['NewChild']),
        edge('./Child.js', `${SRC}section/Child.js`, ['Child'])
      ]
    })
    const b = patch(child, { kind: 'component', exports: ['Child', 'NewChild'] })
    const plan = planGraph(graph, builds({ a: [a], b: [b] }))
    expect(plan.modules.find(({ id }) => id === parent)?.imports.map(({ key }) => key)).toEqual([
      child,
      child
    ])
    const error = refusal(() => planGraph(graph, builds({ a: [a] })))
    expect(error).toMatchObject({
      moduleId: parent,
      importChain: [parent, child],
      dependentBindingIds: ['a']
    })
    expect(error.message).toContain('runtime export "NewChild"')
    expect(planGraph(graph, builds({ b: [b] })).modules).toEqual([b])
  })

  it('resolves lazy directory edges and never substitutes an unqualified loader variant', () => {
    const parent = `${SRC}Parent.tsx`
    const sibling = `${SRC}panels.ts`
    const index = `${SRC}panels/index.ts`
    const icon = `${SRC}panels/icon.svg`
    const raw = `${icon}?raw`
    const graph = baseline([installed(parent, { kind: 'component' })])
    const a = patch(parent, {
      kind: 'component',
      imports: [
        { ...edge('./panels/', `${SRC}panels`, ['default']), lazy: true },
        { ...edge('./panels/icon.svg?raw', raw, ['default']), lazy: true }
      ]
    })
    const directory = [
      patch(sibling, { exports: ['default'] }),
      patch(index, { exports: ['default'] })
    ]
    const missingVariant = refusal(() =>
      planGraph(
        graph,
        builds({ a: [a], b: [...directory, patch(icon, { kind: 'asset', exports: ['default'] })] })
      )
    )
    expect(missingVariant.importChain).toEqual([parent, raw])
    expect(missingVariant.message).toContain('lazy import')
    const companionWithRawLoader = baseline([
      installed(parent, { kind: 'component' }),
      installed(raw, { kind: 'root', exports: ['default'] })
    ])
    const plan = planGraph(companionWithRawLoader, builds({ a: [a], b: directory }))
    expect(plan.modules.find(({ id }) => id === parent)?.imports).toMatchObject([
      { key: index, lazy: true },
      { key: raw, lazy: true }
    ])
    expect(plan.bindingIdsByModule.get(parent)).toEqual(new Set(['a', 'b']))
  })

  it('matches exact hosted package selectors and their runtime members, including lazy imports', () => {
    const consumer = `${SRC}Consumer.tsx`
    const graph = baseline([installed(consumer, { kind: 'component' })], {
      '@vendor/tool': ['default', 'live'],
      '@vendor/tool/subpath': ['subpathOnly']
    })
    const lazy = (selector: string, name: string): LocalModuleCompiledEntry =>
      patch(consumer, {
        kind: 'component',
        imports: [{ ...edge(selector, selector, [name]), lazy: true }]
      })
    const absent = refusal(() =>
      planGraph(graph, builds({ a: [lazy('@vendor/tool/missing', '*')] }))
    )
    expect(absent.importChain).toEqual([consumer, '@vendor/tool/missing'])
    expect(absent.message).toContain('exact package selector')
    expect(() => planGraph(graph, builds({ a: [lazy('@vendor/tool/subpath', 'live')] }))).toThrow(
      'does not provide runtime export "live"'
    )
    expect(
      planGraph(graph, builds({ a: [lazy('@vendor/tool/subpath', 'subpathOnly')] })).modules[0]
        ?.imports[0]?.key
    ).toBe('@vendor/tool/subpath')
  })

  it('resolves cyclic star barrels and aliases to one binding without forwarding a default', () => {
    const consumer = `${SRC}Consumer.tsx`
    const barrel = `${SRC}barrel.ts`
    const left = `${SRC}left.ts`
    const right = `${SRC}right.ts`
    const leaf = `${SRC}leaf.ts`
    const graph = baseline([installed(consumer, { kind: 'component' })])
    const a = patch(consumer, {
      kind: 'component',
      imports: [
        edge('./barrel', `${SRC}barrel`, ['live']),
        edge('./left', `${SRC}left`, ['viaCycle'])
      ]
    })
    const b = [
      patch(barrel, { imports: [star('./left', `${SRC}left`), star('./right', `${SRC}right`)] }),
      patch(left, {
        imports: [
          star('./barrel', `${SRC}barrel`),
          forward('./leaf', `${SRC}leaf`, 'value', 'live')
        ],
        exports: ['live']
      }),
      patch(right, {
        imports: [
          forward('./leaf', `${SRC}leaf`, 'alias', 'live'),
          forward('./leaf', `${SRC}leaf`, 'value', 'viaCycle')
        ],
        exports: ['live', 'viaCycle']
      }),
      patch(leaf, {
        exports: ['value', 'alias', 'default'],
        localBindings: [{ local: 'value', exported: 'alias' }]
      })
    ]
    expect(
      planGraph(graph, builds({ a: [a], b })).modules.find(({ id }) => id === consumer)?.imports
    ).toMatchObject([{ key: barrel }, { key: left }])
    const asksForDefault = { ...a, imports: [edge('./barrel', `${SRC}barrel`, ['default'])] }
    expect(() => planGraph(graph, builds({ a: [asksForDefault], b }))).toThrow(
      'runtime export "default"'
    )
  })

  it('rejects ambiguous named star exports but allows a namespace or an explicit disambiguation', () => {
    const consumer = `${SRC}Consumer.tsx`
    const barrel = `${SRC}barrel.ts`
    const left = `${SRC}left.ts`
    const right = `${SRC}right.ts`
    const graph = baseline([installed(consumer, { kind: 'component' })])
    const consume = (name: string): LocalModuleCompiledEntry =>
      patch(consumer, { kind: 'component', imports: [edge('./barrel', barrel, [name])] })
    const stars = [star('./left', left), star('./right', right)]
    const branches = [patch(left, { exports: ['live'] }), patch(right, { exports: ['live'] })]
    const b = [patch(barrel, { imports: stars }), ...branches]
    const ambiguity = refusal(() => planGraph(graph, builds({ a: [consume('live')], b })))
    expect(ambiguity.importChain).toEqual([consumer, barrel])
    expect(ambiguity.message).toContain('ambiguous runtime export "live"')
    expect(ambiguity.message).toContain(left)
    expect(ambiguity.message).toContain(right)
    expect(planGraph(graph, builds({ a: [consume('*')], b })).modules[0]?.imports[0]?.key).toBe(
      barrel
    )
    const explicit = patch(barrel, {
      exports: ['live'],
      imports: [...stars, forward('./left', left, 'live', 'live')]
    })
    expect(
      planGraph(graph, builds({ a: [consume('live')], b: [explicit, ...branches] })).modules[0]
        ?.imports[0]?.key
    ).toBe(barrel)
  })

  it('validates installed importers and uses edited importer edges rather than their obsolete dependencies', () => {
    const consumer = `${SRC}Consumer.tsx`
    const helper = `${SRC}helper.ts`
    const graph = baseline([
      installed(consumer, { kind: 'component', imports: [edge('./helper', helper, ['old'])] }),
      installed(helper, { exports: ['old'] })
    ])
    const b = patch(helper, { exports: ['replacement'] })
    const stale = refusal(() => planGraph(graph, builds({ b: [b] })))
    expect(stale).toMatchObject({
      moduleId: consumer,
      importChain: [consumer, helper],
      dependentBindingIds: ['b']
    })
    const a = patch(consumer, { kind: 'component' })
    const plan = planGraph(graph, builds({ a: [a], b: [b] }))
    expect(plan.bindingIdsByModule.get(consumer)).toEqual(new Set(['a']))
    expect(previewImpact(graph, [helper])).toEqual([consumer, helper])
  })

  it('attributes a detach blocker through installed barrels to the dependent binding only', () => {
    const consumer = `${SRC}Consumer.tsx`
    const hub = `${SRC}hub.ts`
    const leaf = `${SRC}leaf.ts`
    const provider = `${SRC}provider.ts`
    const independent = `${SRC}independent.ts`
    const graph = baseline([
      installed(consumer, { kind: 'component', imports: [edge('./hub', hub, ['live'])] }),
      installed(hub, { imports: [star('./leaf', leaf), star('./independent', independent)] }),
      installed(leaf, { exports: ['live'] }),
      installed(provider, { exports: ['old'] }),
      installed(independent, { exports: ['unrelated'] })
    ])
    const a = patch(leaf, { imports: [star('./provider', provider)] })
    const b = patch(provider, { exports: ['old', 'live'] })
    const c = patch(independent, { exports: ['unrelated'] })
    const next = planGraph(graph, builds({ a: [a], b: [b], c: [c] }))
    expect(next.bindingIdsByModule.get(consumer)).toEqual(new Set(['a', 'b', 'c']))
    const blocked = refusal(() => planGraph(graph, builds({ a: [a], c: [c] })))
    expect(blocked).toMatchObject({
      moduleId: consumer,
      importChain: [consumer, hub, leaf],
      dependentBindingIds: ['a']
    })
    expect(planGraph(graph, builds({ c: [c] })).modules).toEqual([c])
  })

  it('preserves an edited barrel when removing a different binding repairs its installed consumer', () => {
    const consumer = `${SRC}Consumer.tsx`
    const barrel = `${SRC}barrel.ts`
    const leaf = `${SRC}leaf.ts`
    const provider = `${SRC}provider.ts`
    const graph = baseline([
      installed(consumer, { kind: 'component', imports: [edge('./barrel', barrel, ['live'])] }),
      installed(barrel, { imports: [star('./leaf', leaf)] }),
      installed(leaf, { exports: ['live'] }),
      installed(provider, { exports: ['other'] })
    ])
    const a = patch(barrel, {
      exports: ['extra'],
      imports: [star('./leaf', leaf), star('./provider', provider)]
    })
    const b = patch(leaf)
    const c = patch(provider, { exports: ['other', 'live'] })
    expect(planGraph(graph, builds({ a: [a], b: [b], c: [c] })).modules).toContain(a)
    const blocked = refusal(() => planGraph(graph, builds({ a: [a], b: [b] })))
    expect(blocked).toMatchObject({
      moduleId: consumer,
      importChain: [consumer, barrel, leaf],
      dependentBindingIds: ['b']
    })
    expect(planGraph(graph, builds({ a: [a] })).modules).toEqual([a])
  })

  it('finds a protected store path even through a helper cycle with another accepting branch', () => {
    const store = `${SRC}store/index.ts`
    const slice = `${SRC}store/slices/feature.ts`
    const helper = `${SRC}store/helper.ts`
    const side = `${SRC}Side.tsx`
    const graph = baseline([
      installed(store, { kind: 'root', imports: [edge('./slices/feature', slice, ['action'])] }),
      installed(slice, { exports: ['action'], imports: [edge('../helper', helper, ['value'])] }),
      installed(helper, {
        exports: ['value'],
        imports: [edge('./slices/feature', slice, ['action'])]
      }),
      installed(side, { kind: 'component', imports: [edge('./store/helper', helper, ['value'])] })
    ])
    const a = patch(helper, {
      exports: ['value'],
      imports: [edge('./slices/feature', slice, ['action'])]
    })
    const error = refusal(() => planGraph(graph, builds({ a: [a] })))
    expect(error).toMatchObject({
      moduleId: store,
      importChain: [store, slice, helper],
      dependentBindingIds: ['a']
    })
    expect(error.message).toContain('requires a host reload')
  })

  it('keeps an approved boot overlay that reaches a protected root, and only those bytes', () => {
    const store = `${SRC}store/index.ts`
    const helper = `${SRC}lib/availability.ts`
    const other = `${SRC}lib/other.ts`
    const graph = baseline([
      installed(store, {
        kind: 'root',
        imports: [
          edge('../lib/availability', helper, ['value']),
          edge('../lib/other', other, ['x'])
        ]
      }),
      installed(helper, { exports: ['value'] }),
      installed(other, { exports: ['x'] })
    ])
    const a = patch(helper, { exports: ['value'] })
    expect(refusal(() => planGraph(graph, builds({ a: [a] }))).moduleId).toBe(store)
    const bootApproved = new Map([[helper, a.digest]])
    expect(planGraph(graph, builds({ a: [a] }), { bootApproved }).modules).toEqual([a])
    const changed = patch(helper, { exports: ['value'], digest: 'c'.repeat(64) })
    expect(
      refusal(() => planGraph(graph, builds({ a: [changed] }), { bootApproved }))
    ).toMatchObject({ moduleId: store, dependentBindingIds: ['a'] })
    const sibling = patch(other, { exports: ['x'] })
    expect(
      refusal(() => planGraph(graph, builds({ a: [a, sibling] }), { bootApproved }))
    ).toMatchObject({ moduleId: store, importChain: [store, other], dependentBindingIds: ['a'] })
  })

  it('stops rerun propagation at lazy links and installed lifecycle boundaries', () => {
    const store = `${SRC}store/index.ts`
    const owner = `${SRC}store/actions.ts`
    const helper = `${SRC}store/helper.ts`
    const lifecycle = 'localModuleLifecycle'
    const graph = baseline([
      installed(store, {
        kind: 'root',
        imports: [
          edge('./actions', owner, [lifecycle]),
          { ...edge('./helper', helper, ['value']), lazy: true }
        ]
      }),
      installed(owner, {
        kind: 'stateful',
        exports: [lifecycle],
        imports: [edge('./helper', helper, ['value'])]
      }),
      installed(helper, { exports: ['value'] })
    ])
    const a = patch(helper, { exports: ['value'] })
    const plan = planGraph(graph, builds({ a: [a] }))
    expect(plan.modules).toEqual([a])
    expect(plan.impacted).toContain(owner)
    expect(() => planGraph(graph, builds({ a: [patch(owner, { kind: 'stateful' })] }))).toThrow(
      'missing the localModuleLifecycle export'
    )
  })

  it('ignores same-source bytes in broad selections and rejects changed boot roots and target ABIs', () => {
    const boot = `${SRC}popout.tsx`
    const worker = 'src/main/local-modules/font-list.worker.ts'
    const view = `${SRC}Panel.tsx`
    const graph = baseline([
      installed(boot, { kind: 'root' }),
      installed(worker, { kind: 'worker', exports: ['run'] }),
      installed(view, { kind: 'component' })
    ])
    const viewEdit = patch(view, { kind: 'component' })
    expect(
      planGraph(
        graph,
        builds({ a: [patch(boot, { kind: 'root', digest: BASE_DIGEST }), viewEdit] })
      ).modules
    ).toEqual([viewEdit])
    expect(() => planGraph(graph, builds({ a: [patch(boot, { kind: 'root' })] }))).toThrow(
      'requires a host reload'
    )
    expect(() =>
      planGraph(
        graph,
        builds({ a: [patch(worker, { kind: 'worker', exports: ['run', 'extra'] })] })
      )
    ).toThrow('installed worker ABI')
    expect(() => planGraph(graph, builds({ a: [patch(view)] }))).toThrow(
      'changes the installed target ABI'
    )
  })

  it('requires a stylesheet URL to link to an asset rather than a JS default export', () => {
    const stylesheet = `${SRC}Panel.css`
    const dependency = `${SRC}logo.ts`
    const graph = baseline([installed(stylesheet, { kind: 'style' })])
    const style = patch(stylesheet, {
      kind: 'style',
      imports: [edge('logo.ts', dependency, ['default'])]
    })
    const script = patch(dependency, { exports: ['default'] })
    const error = refusal(() => planGraph(graph, builds({ a: [style], b: [script] })))
    expect(error.importChain).toEqual([stylesheet, dependency])
    expect(error.message).toContain('requires an asset target, not helper')
  })

  it('protects installed loader variants even when their physical source is not an installed module ID', () => {
    const source = `${SRC}message.svg`
    const variant = `${source}?raw`
    const graph = baseline([installed(variant, { kind: 'root', exports: ['default'] })])
    const bytes = patch(source, { kind: 'asset', digest: BASE_DIGEST, exports: ['default'] })
    expect(planGraph(graph, builds({ a: [bytes] })).modules).toEqual([])
    expect(previewImpact(graph, [source])).toEqual([source, variant])
    const error = refusal(() =>
      planGraph(graph, builds({ a: [{ ...bytes, digest: PATCH_DIGEST }] }))
    )
    expect(error.importChain).toEqual([variant, source])
    expect(error.message).toContain('requires a host reload')
  })

  it('rejects overlapping claims when another selector picks up a newly created file', () => {
    const id = `${SRC}new-icon.svg`
    const graph = baseline([])
    const a = patch(id, { kind: 'asset', exports: ['default'] })
    const b = patch(id, { kind: 'asset', exports: ['default'] })
    expect(planGraph(graph, builds({ a: [a] })).modules).toEqual([a])
    const conflict = refusal(() => planGraph(graph, builds({ a: [a], b: [b] })))
    expect(conflict.moduleId).toBe(id)
    expect(conflict.message).toContain('claimed by both a and b')
  })
})
