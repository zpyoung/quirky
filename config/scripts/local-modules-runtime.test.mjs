import { afterEach, describe, expect, it, vi } from 'vitest'
import { createModuleRegistry, factoryDefinition } from '../module-lab/module-registry.js'
import { startLocalModules } from '../module-lab/runtime.js'
import { createLocalModuleLifecycle } from '../../src/shared/local-modules/lifecycle.ts'

const { css } = vi.hoisted(() => ({ css: new Map() }))
vi.mock('../module-lab/style-runtime.js', () => ({
  activateModuleStyles: vi.fn(),
  async stageStyles(snapshot) {
    let pending = true
    return {
      commit() {
        if (pending) {
          pending = false
          css.set(snapshot.revision, 'committed')
        }
      },
      discard() {
        if (pending) {
          pending = false
          css.set(snapshot.revision, 'discarded')
        }
      }
    }
  }
}))

const moduleId = (name) => `src/renderer/src/${name}.tsx`
const edge = (spec, key, names, lazy) => ({ spec, key, names, lazy })
const snapshot = (revision, modules = []) => ({ revision, modules, chatOverride: false })

function source(id, version, kind, imports = []) {
  return {
    id,
    kind,
    imports,
    bindingId: id.split('/').at(-1).split('.')[0],
    digest: version.toString(16).padStart(64, '0'),
    url: `quirky-local-module://artifact/v${version}/${id.split('/').at(-1)}.js`
  }
}

function installed(registry, id, kind, imports, native, factory, exports = Object.keys(native)) {
  registry.provide(id, () => native)
  if (kind !== 'root') {
    registry.baseline(id, kind, imports, factory, exports)
  }
  registry.loaded(id, imports)
}

function publish(registry, sources, definitions, demanded = []) {
  const overlay = new Map(sources.map((entry) => [entry.id, entry]))
  const plan = registry.plan(overlay, definitions, demanded)
  expect(plan.pending.size + plan.native.size).toBe(0)
  registry
    .stage(
      plan,
      () => ({}),
      () => {}
    )
    .commit()
}

function renderFixture() {
  let offered = snapshot(0)
  let listen
  let watchScript
  let watchAck
  const scripts = []
  const acks = []
  const create = vi.fn(() => ({ dataset: {}, remove: vi.fn() }))
  const host = new EventTarget()
  host.document = {
    currentScript: undefined,
    createElement: create,
    head: {
      append(script) {
        scripts.push(script)
        watchScript?.(script)
      }
    }
  }
  host.reportError = vi.fn()
  host.api = {
    localModules: {
      snapshot: vi.fn(async () => offered),
      onSnapshot(listener) {
        listen = listener
        return () => {
          listen = undefined
        }
      },
      acknowledge(ack) {
        acks.push(ack)
        watchAck?.(ack)
      }
    }
  }
  const families = new Map()
  const types = new WeakSet()
  const runtime = (() => {
    vi.stubGlobal('window', host)
    return startLocalModules({
      injectIntoGlobalHook() {},
      count: () => families.size,
      register(type, key) {
        if (!types.has(type)) {
          types.add(type)
          families.set(key, type)
        }
      },
      createSignatureFunctionForTransform: () => (type) => type,
      performReactRefresh: () => ({ staleFamilies: new Set() })
    })
  })()
  hosts.push(host)
  function take(records, ready, watch) {
    const existing = records.find(ready)
    if (existing) {
      return Promise.resolve(existing)
    }
    return new Promise((resolve) =>
      watch((value) => {
        if (ready(value)) {
          watch(undefined)
          resolve(value)
        }
      })
    )
  }
  return {
    host,
    runtime,
    families,
    acks,
    scripts,
    offer(next) {
      offered = next
      listen?.(next)
    },
    script(source) {
      return take(
        scripts,
        ({ src, onload }) => src === source.url && onload,
        (fn) => {
          watchScript = fn
        }
      )
    },
    ack(revision, condition = () => true) {
      return take(
        acks,
        (ack) => ack.revision === revision && condition(ack),
        (fn) => {
          watchAck = fn
        }
      )
    },
    deliver(script, source, factory, exports, imports = source.imports) {
      host.document.currentScript = script
      try {
        runtime.define(source.id, imports, factory, exports)
      } finally {
        host.document.currentScript = undefined
      }
      script.onload?.()
    }
  }
}

const hosts = []
afterEach(() => {
  for (const host of hosts.splice(0)) {
    host.dispatchEvent(new Event('pagehide'))
  }
  css.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function componentFactory(text, signature = 'useState{draft}') {
  return (_module, exports, _require, register, signatures) => {
    exports.View = function View() {
      return text
    }
    signatures()(exports.View, signature)
    register(exports.View, 'View')
  }
}

function installComponent(fixture, id, text) {
  const { runtime } = fixture
  function View() {
    return text
  }
  runtime.signatures(id)()(View, 'useState{draft}')
  runtime.register(View, `${id} View`, id)
  installed(runtime, id, 'component', [], { View }, componentFactory(text))
  return View
}

describe('local module namespaces', () => {
  it('rebuilds an installed barrel and its accepting importer around a cycle, then detaches', () => {
    const read = moduleId('read')
    const peer = moduleId('peer')
    const barrel = moduleId('barrel')
    const view = moduleId('view')
    const readImports = [edge('./peer', peer, ['value'])]
    const peerImports = [edge('./read', read, ['read'])]
    const barrelImports = [edge('./read', read, ['*'])]
    const viewImports = [edge('./barrel', barrel, ['read'])]
    const registry = createModuleRegistry()
    const nativeRead = () => 'stock'
    installed(
      registry,
      read,
      'helper',
      readImports,
      { read: nativeRead },
      (_m, exports, require) => {
        const imported = require('./peer')
        exports.read = () => imported.value
      }
    )
    installed(
      registry,
      peer,
      'helper',
      peerImports,
      { value: 'stock' },
      (_m, exports, require) => {
        const imported = require('./read')
        exports.value = 'stock'
        exports.callRead = () => imported.read()
      },
      ['value', 'callRead']
    )
    registry.provide(barrel, () => ({ read: nativeRead }))
    registry.baseline(
      barrel,
      'helper',
      barrelImports,
      (_m, _e, require) => require('./read'),
      [],
      [{ spec: './read', imported: '*', exported: '*' }]
    )
    registry.loaded(barrel, barrelImports)
    installed(
      registry,
      view,
      'component',
      viewImports,
      { value: nativeRead },
      (_m, exports, require) => {
        const imported = require('./barrel')
        exports.value = () => imported.read()
      }
    )

    const first = source(read, 1, 'helper', readImports)
    const second = source(peer, 1, 'helper', peerImports)
    const readFactory = factoryDefinition(
      [edge('./peer', 'unresolved', ['value'])],
      (_m, exports, require) => {
        const imported = require('./peer')
        exports.read = () => imported.value
      },
      ['read']
    )
    const peerFactory = (value) =>
      factoryDefinition(
        peerImports,
        (_m, exports, require) => {
          const imported = require('./read')
          exports.value = value
          exports.callRead = () => imported.read()
        },
        ['value', 'callRead']
      )
    const consumer = registry.namespace(view)
    const stars = registry.namespace(barrel)
    publish(
      registry,
      [first, second],
      new Map([
        [read, readFactory],
        [peer, peerFactory('one')]
      ])
    )
    expect(consumer.value()).toBe('one')
    expect(registry.namespace(peer).callRead()).toBe('one')
    expect(Object.keys(stars)).toEqual(['read'])

    publish(
      registry,
      [first, source(peer, 2, 'helper', peerImports)],
      new Map([
        [read, readFactory],
        [peer, peerFactory('two')]
      ])
    )
    expect(stars.read()).toBe('two')
    expect(registry.namespace(view)).toBe(consumer)
    expect(consumer.value()).toBe('two')

    publish(registry, [], new Map())
    expect(consumer.value()).toBe('stock')
    expect(registry.counts()).toEqual({ active: 0, retained: 0 })
  })

  it('omits ambiguous stars but resolves two paths to the same named binding', () => {
    const original = moduleId('origin')
    const other = moduleId('other')
    const first = moduleId('first')
    const second = moduleId('second')
    const barrel = moduleId('all')
    const registry = createModuleRegistry()
    registry.provide(original, () => ({ alias: 1, value: 1 }))
    registry.baseline(
      original,
      'helper',
      [],
      () => {},
      ['alias', 'value'],
      [],
      [{ local: 'value', exported: 'alias' }]
    )
    registry.provide(other, () => ({ conflict: 'other' }))
    const reexport = (id, imported) => {
      const imports = [edge('./origin', original, [imported]), edge('./other', other, ['conflict'])]
      return [
        source(id, 1, 'helper', imports),
        factoryDefinition(
          imports,
          (_m, exports) => {
            exports.conflict = id
          },
          ['same', 'conflict'],
          [{ spec: './origin', imported, exported: 'same' }]
        )
      ]
    }
    const [a, aFactory] = reexport(first, 'alias')
    const [b, bFactory] = reexport(second, 'value')
    const imports = [edge('./first', first, ['*']), edge('./second', second, ['*'])]
    const c = source(barrel, 1, 'helper', imports)
    const cFactory = factoryDefinition(
      imports,
      (_m, _e, require) => {
        require('./first')
        require('./second')
      },
      [],
      imports.map(({ spec }) => ({ spec, imported: '*', exported: '*' }))
    )
    publish(
      registry,
      [a, b, c],
      new Map([
        [first, aFactory],
        [second, bFactory],
        [barrel, cFactory]
      ]),
      [barrel]
    )
    const exposed = registry.namespace(barrel)
    expect(Object.keys(exposed)).toEqual(['same'])
    expect(exposed.same).toBe(1)
    expect('conflict' in exposed).toBe(false)
  })

  it('preflights every eager helper path, including a protected importer outside a cycle', () => {
    const a = moduleId('a')
    const b = moduleId('b')
    const root = moduleId('root')
    const registry = createModuleRegistry()
    const aImports = [edge('./b', b, ['value'])]
    installed(registry, a, 'helper', aImports, { value: 1 }, () => {})
    installed(registry, b, 'helper', [edge('./a', a, ['value'])], { value: 1 }, () => {})
    installed(registry, root, 'root', [edge('./b', b, ['value'])], {}, () => {})
    expect(() =>
      registry.plan(new Map([[a, source(a, 1, 'helper', aImports)]]), new Map(), [])
    ).toThrow(`${a} → ${b} → ${root}`)
  })

  it('rejects a cyclic read of an uninitialized export before any layer becomes visible', () => {
    const a = moduleId('a')
    const b = moduleId('b')
    const aImports = [edge('./b', b, ['value'])]
    const bImports = [edge('./a', a, ['value'])]
    const aFactory = factoryDefinition(
      aImports,
      (_m, exports, require) => {
        exports.value = require('./b').value
      },
      ['value']
    )
    const bFactory = factoryDefinition(
      bImports,
      (_m, exports, require) => {
        exports.value = require('./a').value
      },
      ['value']
    )
    const registry = createModuleRegistry()
    const overlay = new Map([
      [a, source(a, 1, 'helper', aImports)],
      [b, source(b, 1, 'helper', bImports)]
    ])
    const plan = registry.plan(
      overlay,
      new Map([
        [a, aFactory],
        [b, bFactory]
      ]),
      [a]
    )
    expect(() =>
      registry.stage(
        plan,
        () => ({}),
        () => {}
      )
    ).toThrow('before initialization')
    expect(registry.namespace(a)).toBeUndefined()
  })
})

describe('companion revision reconciliation', () => {
  it('does not authorize an arbitrary script URL as a module artifact', async () => {
    const fixture = renderFixture()
    const id = moduleId('view')
    installComponent(fixture, id, 'installed')
    fixture.offer(
      snapshot(1, [{ ...source(id, 1, 'component'), url: 'https://example.test/view.js' }])
    )
    expect(await fixture.ack(1)).toMatchObject({
      failedId: id,
      error: expect.stringContaining('Invalid local module artifact URL')
    })
    expect(fixture.scripts).toEqual([])
  })

  it('drops a superseded script registration and lets another window finish without it', async () => {
    const a = renderFixture()
    const b = renderFixture()
    const id = moduleId('view')
    installComponent(a, id, 'installed')
    installComponent(b, id, 'installed')
    const one = source(id, 1, 'component')
    const two = source(id, 2, 'component')
    a.offer(snapshot(1, [one]))
    b.offer(snapshot(1, [one]))
    const stale = await a.script(one)
    await b.script(one)
    const firstA = a.runtime.beforeFirstRender()
    const firstB = b.runtime.beforeFirstRender()
    b.host.dispatchEvent(new Event('pagehide'))
    a.offer(snapshot(2, [two]))
    const latest = await a.script(two)
    a.deliver(stale, one, componentFactory('stale'), ['View'])
    a.deliver(latest, two, componentFactory('latest'), ['View'])
    expect(await a.ack(2)).toEqual({ revision: 2 })
    expect(await firstA).toBe(true)
    expect(await firstB).toBe(false)
    expect(a.acks.find(({ revision }) => revision === 1)).toBeUndefined()
    expect(b.acks.find(({ revision }) => revision === 1)).toBeUndefined()
    expect((await a.runtime.importInstalled(id)).View()).toBe('latest')
    expect(stale.remove).toHaveBeenCalledTimes(1)
  })

  it('uses the latest overlay on first native lazy use and restores a fresh installed family', async () => {
    const fixture = renderFixture()
    const id = moduleId('unopened-pane')
    const one = source(id, 1, 'component')
    const two = source(id, 2, 'component')
    fixture.offer(snapshot(1, [one]))
    await fixture.ack(1)
    fixture.offer(snapshot(2, [two]))
    await fixture.ack(2)
    expect(fixture.scripts).toEqual([])
    let baseline
    const loading = fixture.runtime.importInstalled(id, async () => {
      baseline = installComponent(fixture, id, 'installed')
    })
    fixture.deliver(await fixture.script(two), two, componentFactory('latest'), ['View'])
    const namespace = await loading
    expect(namespace.View()).toBe('latest')

    fixture.offer(snapshot(3))
    await fixture.ack(3)
    expect(namespace.View()).toBe('installed')
    expect(namespace.View).not.toBe(baseline)
    expect(fixture.families.get(`${id} View`)).toBe(namespace.View)
    expect(fixture.runtime.stats()).toMatchObject({ active: 0, retained: 0, scripts: 0 })
  })

  it('does not execute superseded lazy bytes registered after detach before first evaluation', async () => {
    const fixture = renderFixture()
    const id = moduleId('unopened-detached-pane')
    const one = source(id, 1, 'component')
    fixture.offer(snapshot(1, [one]))
    await fixture.ack(1)
    expect(fixture.scripts).toEqual([])
    const loading = fixture.runtime.importInstalled(id, async () => {
      installComponent(fixture, id, 'installed')
    })
    const stale = await fixture.script(one)
    fixture.offer(snapshot(2))
    await fixture.ack(2)
    const executed = vi.fn((_module, exports) => {
      exports.View = () => 'detached'
    })
    fixture.deliver(stale, one, executed, ['View'])
    const namespace = await loading
    expect(executed).not.toHaveBeenCalled()
    expect(namespace.View()).toBe('installed')
    expect((await fixture.runtime.importInstalled(id)).View()).toBe('installed')
    expect(executed).not.toHaveBeenCalled()
    expect(stale.remove).toHaveBeenCalledTimes(1)
    expect(fixture.runtime.stats()).toMatchObject({ scripts: 0 })
  })

  it('loads an installed lazy chunk only when a patched importer adds a static edge to it', async () => {
    const fixture = renderFixture()
    const view = moduleId('view')
    const dependency = moduleId('dormant')
    installComponent(fixture, view, 'installed')
    const load = vi.fn(() => {
      installed(
        fixture.runtime,
        dependency,
        'helper',
        [],
        { value: 'installed dependency' },
        (_m, exports) => {
          exports.value = 'installed dependency'
        }
      )
    })
    fixture.runtime.provideLoader(dependency, load)
    const next = source(view, 1, 'component', [edge('./dormant', dependency, ['value'])])
    fixture.offer(snapshot(1, [next]))
    const script = await fixture.script(next)
    expect(load).not.toHaveBeenCalled()
    fixture.deliver(
      script,
      next,
      (_m, exports, require, register, signatures) => {
        const imported = require('./dormant')
        exports.View = () => imported.value
        signatures()(exports.View, 'useState{draft}')
        register(exports.View, 'View')
      },
      ['View']
    )
    expect(await fixture.ack(1)).toEqual({ revision: 1 })
    expect(load).toHaveBeenCalledOnce()
    expect((await fixture.runtime.importInstalled(view)).View()).toBe('installed dependency')
  })

  it('defers a missing installed provider in only that window and resumes when it is loaded', async () => {
    const fixture = renderFixture()
    const view = moduleId('view')
    const provider = 'example-installed-library'
    installComponent(fixture, view, 'installed')
    const next = source(view, 1, 'component', [edge(provider, provider, ['value'])])
    const factory = (_m, exports, require, register, signatures) => {
      const imported = require(provider)
      exports.View = () => imported.value
      signatures()(exports.View, 'useState{draft}')
      register(exports.View, 'View')
    }
    fixture.offer(snapshot(1, [next]))
    fixture.deliver(await fixture.script(next), next, factory, ['View'])
    expect(await fixture.ack(1)).toEqual({
      revision: 1,
      deferred: true,
      error: expect.stringContaining(provider)
    })
    expect((await fixture.runtime.importInstalled(view)).View()).toBe('installed')

    fixture.runtime.provide(provider, () => ({ value: 'now reachable' }), ['value'])
    fixture.runtime.loaded(moduleId('newly-opened-panel'))
    fixture.deliver(await fixture.script(next), next, factory, ['View'])
    expect(await fixture.ack(1, (ack) => !ack.error)).toEqual({ revision: 1 })
    expect((await fixture.runtime.importInstalled(view)).View()).toBe('now reachable')
  })

  it('reports the overlay digest only for a module whose overlay implementation was evaluated', async () => {
    const fixture = renderFixture()
    const evaluated = moduleId('evaluated-pane')
    const dormant = moduleId('dormant-pane')
    installComponent(fixture, evaluated, 'installed')
    const one = source(evaluated, 1, 'component')
    const lazy = source(dormant, 2, 'component')
    expect(fixture.runtime.loadedDigest(evaluated)).toBeUndefined()

    fixture.offer(snapshot(1, [one, lazy]))
    fixture.deliver(await fixture.script(one), one, componentFactory('patched'), ['View'])
    await fixture.ack(1)
    expect(fixture.runtime.loadedDigest(evaluated)).toBe(one.digest)
    // a lazy overlay that no window imported has not been evaluated yet
    expect(fixture.runtime.loadedDigest(dormant)).toBeUndefined()

    fixture.offer(snapshot(2))
    await fixture.ack(2)
    expect(fixture.runtime.loadedDigest(evaluated)).toBeUndefined()
  })

  it('serves a newly added lazy module through the active canonical edge', async () => {
    const fixture = renderFixture()
    const importer = moduleId('view')
    const target = moduleId('new-file')
    installComponent(fixture, importer, 'installed')
    const parent = source(importer, 1, 'component', [edge('./new-file', target, ['*'], true)])
    const child = source(target, 1, 'helper')
    fixture.offer(snapshot(1, [parent, child]))
    fixture.deliver(
      await fixture.script(parent),
      parent,
      (_m, exports, _require, register, signatures, importLazy) => {
        exports.View = () => importLazy('./new-file')
        signatures()(exports.View, 'useState{draft}')
        register(exports.View, 'View')
      },
      ['View'],
      [edge('./new-file', 'unresolved', ['*'], true)]
    )
    await fixture.ack(1)
    expect(fixture.scripts.map(({ src }) => src)).toEqual([parent.url])
    const result = (await fixture.runtime.importInstalled(importer)).View()
    fixture.deliver(
      await fixture.script(child),
      child,
      (_m, exports) => {
        exports.value = 'new helper'
      },
      ['value']
    )
    expect((await result).value).toBe('new helper')
  })

  it('discards styles on incompatible hooks and keeps the live namespace and family untouched', async () => {
    const fixture = renderFixture()
    const id = moduleId('view')
    const baseline = installComponent(fixture, id, 'installed')
    const next = source(id, 1, 'component')
    fixture.offer(snapshot(1, [next]))
    fixture.deliver(
      await fixture.script(next),
      next,
      componentFactory('incompatible', 'useRef{draft}'),
      ['View']
    )
    expect(await fixture.ack(1)).toMatchObject({
      failedId: id,
      error: expect.stringContaining('Hook signature changed')
    })
    expect(css.get(1)).toBe('discarded')
    expect(fixture.families.get(`${id} View`)).toBe(baseline)
    expect((await fixture.runtime.importInstalled(id)).View()).toBe('installed')
  })

  it('discards prepared state and styles when another state owner rejects the same revision', async () => {
    const fixture = renderFixture()
    const first = moduleId('first-state-owner')
    const second = moduleId('second-state-owner')
    const setup = (id, prepare) => {
      installed(fixture.runtime, id, 'stateful', [], { localModuleLifecycle: null }, () => {})
      fixture.runtime.registerState(id, { prepare })
    }
    const activate = vi.fn()
    const discard = vi.fn(() => [])
    setup(first, () => ({ activate, discard }))
    setup(second, () => {
      throw new Error('incompatible state schema')
    })
    const a = source(first, 1, 'stateful')
    const b = source(second, 1, 'stateful')
    fixture.offer(snapshot(1, [a, b]))
    for (const patch of [a, b]) {
      fixture.deliver(
        await fixture.script(patch),
        patch,
        (_m, exports) => {
          exports.localModuleLifecycle = { stateVersion: 2 }
        },
        ['localModuleLifecycle']
      )
    }
    expect(await fixture.ack(1)).toMatchObject({
      failedId: second,
      error: expect.stringContaining('incompatible state schema')
    })
    expect(discard).toHaveBeenCalledOnce()
    expect(activate).not.toHaveBeenCalled()
    expect(css.get(1)).toBe('discarded')
    expect((await fixture.runtime.importInstalled(first)).localModuleLifecycle).toBeNull()
  })

  it('transfers state using the old helper while staging actions against the new helper', async () => {
    const fixture = renderFixture()
    const dependency = moduleId('state-dependency')
    const stateful = moduleId('stateful-snapshot')
    const imports = [edge('./dependency', dependency, ['value'])]
    const makeLifecycle = (helperValue) => ({
      stateVersion: 1,
      decodeState: (transfer) => `${transfer?.value ?? 'initial'} → ${helperValue()}`,
      prepare: (state) => ({ actions: { read: () => state }, snapshot: helperValue })
    })
    const installedLifecycle = makeLifecycle(() => 'installed')
    const owner = createLocalModuleLifecycle({}, installedLifecycle)
    const read = owner.bind((actions) => actions.read)
    installed(fixture.runtime, dependency, 'helper', [], { value: 'installed' }, (_m, exports) => {
      exports.value = 'installed'
    })
    installed(
      fixture.runtime,
      stateful,
      'stateful',
      imports,
      { localModuleLifecycle: installedLifecycle },
      (_m, exports, require) => {
        const input = require('./dependency')
        exports.localModuleLifecycle = makeLifecycle(() => input.value)
      }
    )
    fixture.runtime.registerState(stateful, owner.runtime)

    const state = source(stateful, 1, 'stateful', imports)
    const first = source(dependency, 1, 'helper')
    fixture.offer(snapshot(1, [state, first]))
    fixture.deliver(
      await fixture.script(state),
      state,
      (_m, exports, require) => {
        const input = require('./dependency')
        exports.localModuleLifecycle = makeLifecycle(() => input.value)
      },
      ['localModuleLifecycle']
    )
    fixture.deliver(
      await fixture.script(first),
      first,
      (_m, exports) => {
        exports.value = 'one'
      },
      ['value']
    )
    expect(await fixture.ack(1)).toEqual({ revision: 1 })
    expect(read()).toBe('installed → one')

    const second = source(dependency, 2, 'helper')
    fixture.offer(snapshot(2, [state, second]))
    fixture.deliver(
      await fixture.script(second),
      second,
      (_m, exports) => {
        exports.value = 'two'
      },
      ['value']
    )
    expect(await fixture.ack(2)).toEqual({ revision: 2 })
    expect(read()).toBe('one → two')
  })

  it('quarantines a caught render failure by artifact and ignores late errors after compensation', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fixture = renderFixture()
    const parent = moduleId('parent')
    const child = moduleId('child')
    installComponent(fixture, parent, 'installed parent')
    installComponent(fixture, child, 'installed child')
    const a = source(parent, 1, 'component')
    const b = source(child, 1, 'component')
    fixture.offer(snapshot(1, [a, b]))
    for (const patch of [a, b]) {
      fixture.deliver(await fixture.script(patch), patch, componentFactory(`overlay ${patch.id}`), [
        'View'
      ])
    }
    await fixture.ack(1)
    const error = new Error('child render failed')
    error.stack = `Error: child render failed\n    at View (${b.url}:1:12)`
    fixture.runtime.caught(error, { componentStack: `\n    at Parent (${a.url}:3:1)` })
    expect(await fixture.ack(1, (ack) => Boolean(ack.error))).toMatchObject({ failedId: child })

    fixture.offer(snapshot(2, [a]))
    await fixture.ack(2)
    fixture.runtime.uncaught(error, { componentStack: `\n    at Parent (${a.url}:3:1)` })
    expect(fixture.acks.find((ack) => ack.revision === 2 && ack.error)).toBeUndefined()
    expect((await fixture.runtime.importInstalled(parent)).View()).toBe(`overlay ${parent}`)
    expect((await fixture.runtime.importInstalled(child)).View()).toBe('installed child')
  })

  it('restores installed factories on capability loss and retries the same revision when available', async () => {
    const fixture = renderFixture()
    const id = moduleId('capability-view')
    installComponent(fixture, id, 'installed')
    let supported = true
    const check = async () => {
      if (!supported) {
        throw new Error('Older server does not support catalogs.v2')
      }
    }
    fixture.runtime.setCapabilities(check)
    const next = { ...source(id, 1, 'component'), requires: ['catalogs.v2'] }
    fixture.offer(snapshot(1, [next]))
    fixture.deliver(await fixture.script(next), next, componentFactory('overlay'), ['View'])
    await fixture.ack(1)
    const namespace = await fixture.runtime.importInstalled(id)
    supported = false
    fixture.runtime.setCapabilities(check)
    expect(await fixture.ack(1, (ack) => ack.deferred === true)).toMatchObject({
      installed: true,
      error: 'Older server does not support catalogs.v2'
    })
    expect(namespace.View()).toBe('installed')

    supported = true
    fixture.runtime.setCapabilities(check)
    fixture.deliver(await fixture.script(next), next, componentFactory('overlay'), ['View'])
    expect(await fixture.runtime.importInstalled(id)).toBe(namespace)
    expect(namespace.View()).toBe('overlay')
    expect(fixture.acks.filter((ack) => ack.revision === 1 && !ack.error)).toHaveLength(2)
  })
})
