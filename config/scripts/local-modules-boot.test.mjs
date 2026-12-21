import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createModuleRegistry } from '../module-lab/module-registry.js'
import { planBoot } from '../module-lab/boot-runtime.js'
import { startLocalModules } from '../module-lab/runtime.js'
import { bootNativeRegistration } from '../module-lab/transform-boot.mjs'

vi.mock('../module-lab/style-runtime.js', () => ({
  activateModuleStyles: vi.fn(),
  async stageStyles() {
    return { commit() {}, discard() {} }
  }
}))

const entryModule = 'src/renderer/src/main.tsx'
const rootModule = 'src/renderer/src/store-root.ts'
const parentModule = 'src/renderer/src/parent.tsx'
const helperModule = 'src/renderer/src/helper.ts'
const plan = 'p'.repeat(64)
const edge = (spec, key, names) => ({ spec, key, names })
const hosts = []

afterEach(() => {
  for (const host of hosts.splice(0)) {
    host.dispatchEvent(new Event('pagehide'))
  }
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function rootOverlay(version = 1) {
  return {
    id: rootModule,
    kind: 'root',
    imports: [],
    bindingId: 'root-binding',
    digest: version.toString(16).padStart(64, '0'),
    url: `quirky-local-module://artifact/v${version}/store-root.js`
  }
}

function snapshot(revision, modules = [], entries) {
  return {
    revision,
    modules,
    chatOverride: false,
    ...(entries ? { boot: { planId: plan, entries } } : {})
  }
}

/** A window on a companion page whose artifact scripts register the factories in `artifacts`. */
function windowFixture(first, page, artifacts = {}) {
  const host = new EventTarget()
  const acks = []
  let listen
  host.location = { href: `file:///installed/out/renderer/local-${page}.html` }
  host.reportError = vi.fn()
  host.document = {
    currentScript: undefined,
    createElement: () => {
      const script = { dataset: {}, remove: vi.fn(), onload: null, onerror: null }
      Object.defineProperty(script, 'src', {
        set(url) {
          const artifact = artifacts[url]
          queueMicrotask(() => {
            host.document.currentScript = script
            try {
              runtime.define(artifact.id, [], artifact.factory, artifact.exports)
            } finally {
              host.document.currentScript = undefined
            }
            script.onload?.()
          })
        }
      })
      return script
    },
    head: { append() {} }
  }
  host.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { onCommitFiberRoot() {} }
  host.api = {
    localModules: {
      snapshot: vi.fn(async () => first),
      onSnapshot(listener) {
        listen = listener
        return () => {
          listen = undefined
        }
      },
      acknowledge: (ack) => acks.push(ack)
    }
  }
  vi.stubGlobal('window', host)
  const runtime = startLocalModules({
    injectIntoGlobalHook() {},
    count: () => 0,
    register() {},
    createSignatureFunctionForTransform: () => (type) => type,
    performReactRefresh: () => ({ staleFamilies: new Set() })
  })
  hosts.push(host)
  return {
    runtime,
    acks,
    host,
    offer: (next) => listen?.(next),
    commitFirstRender: () =>
      host.__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, { current: { child: {} } })
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('guarded window boot', () => {
  it('imports the installed entry when the snapshot does not select this entry', async () => {
    const { runtime } = windowFixture(snapshot(3, [rootOverlay()], ['popout']), 'index')
    const loadNative = vi.fn(async () => {})
    const loadBoot = vi.fn(async () => {})
    await runtime.bootstrap({ entry: 'index', module: entryModule }, loadNative, loadBoot)
    expect(loadNative).toHaveBeenCalledOnce()
    expect(loadBoot).not.toHaveBeenCalled()
  })

  it('evaluates the entry and its root overlay through the registry before any installed code', async () => {
    const order = []
    const overlay = rootOverlay()
    const { runtime, acks, commitFirstRender } = windowFixture(
      snapshot(4, [overlay], ['index']),
      'index',
      {
        [overlay.url]: {
          id: rootModule,
          exports: ['value'],
          factory: (_module, exports) => {
            order.push('overlay root')
            exports.value = 'overlay'
          }
        }
      }
    )
    runtime.bootFactory(entryModule, 'root', () => [
      [edge('./store-root', rootModule, ['value']), edge('./helper', helperModule, ['label'])],
      (_module, exports, load) => {
        order.push(`entry sees ${load('./store-root').value} ${load('./helper').label}`)
        exports.done = true
      },
      ['done']
    ])
    runtime.bootFactory(rootModule, 'root', () => [
      [],
      (_module, exports) => {
        order.push('installed root')
        exports.value = 'installed'
      },
      ['value']
    ])
    runtime.provideLoader(helperModule, async () => {
      order.push('native helper chunk')
      runtime.provide(helperModule, () => ({ label: 'native' }))
      runtime.loaded(helperModule, [])
    })
    const loadNative = vi.fn(async () => order.push('native entry'))
    const booted = runtime.bootstrap(
      { entry: 'index', module: entryModule },
      loadNative,
      async () => order.push('boot chunks')
    )
    await vi.waitFor(() => expect(order).toContain('entry sees overlay native'))
    expect(acks).toEqual([])
    commitFirstRender()
    await booted
    await settle()
    expect(order).toEqual([
      'boot chunks',
      'native helper chunk',
      'overlay root',
      'entry sees overlay native'
    ])
    expect(loadNative).not.toHaveBeenCalled()
    expect(acks).toEqual([{ revision: 4 }])
  })

  it('evaluates modules that import a booted root through the registry instead of natively', async () => {
    const order = []
    const overlay = rootOverlay()
    const { runtime, commitFirstRender } = windowFixture(
      snapshot(5, [overlay], ['index']),
      'index',
      {
        [overlay.url]: {
          id: rootModule,
          exports: ['value'],
          factory: (_module, exports) => {
            exports.value = 'overlay'
          }
        }
      }
    )
    runtime.bootFactory(entryModule, 'root', () => [
      [edge('./parent', parentModule, ['read'])],
      (_module, exports, load) => {
        order.push(`entry reads ${load('./parent').read()}`)
        exports.done = true
      },
      ['done']
    ])
    runtime.bootFactory(parentModule, 'helper', () => [
      [edge('./store-root', rootModule, ['value'])],
      (_module, exports, load) => {
        exports.read = () => load('./store-root').value
      },
      ['read']
    ])
    runtime.bootFactory(rootModule, 'root', () => [[], () => {}, ['value']])
    runtime.provideLoader(parentModule, async () => {
      order.push('native parent')
      runtime.provide(parentModule, () => ({ read: () => 'native' }))
      runtime.loaded(parentModule, [])
    })
    const booted = runtime.bootstrap(
      { entry: 'index', module: entryModule },
      async () => {},
      async () => {}
    )
    await vi.waitFor(() => expect(order).toContain('entry reads overlay'))
    commitFirstRender()
    await booted
    expect(order).toEqual(['entry reads overlay'])
  })

  it('reports a failing root overlay once with its module and never imports the installed entry', async () => {
    const overlay = rootOverlay()
    const { runtime, acks } = windowFixture(snapshot(6, [overlay], ['index']), 'index', {
      [overlay.url]: {
        id: rootModule,
        exports: ['value'],
        factory: () => {
          throw new Error('top-level effect failed')
        }
      }
    })
    runtime.bootFactory(entryModule, 'root', () => [
      [edge('./store-root', rootModule, ['value'])],
      (_module, _exports, load) => load('./store-root').value,
      []
    ])
    runtime.bootFactory(rootModule, 'root', () => [[], () => {}, ['value']])
    const loadNative = vi.fn(async () => {})
    await runtime.bootstrap({ entry: 'index', module: entryModule }, loadNative, async () => {})
    await settle()
    expect(loadNative).not.toHaveBeenCalled()
    expect(acks).toEqual([
      expect.objectContaining({ revision: 6, failedId: rootModule, error: expect.any(String) })
    ])
  })

  it('refuses a boot that must evaluate a module only the installed build can run', () => {
    const registry = createModuleRegistry()
    registry.bootFactory(entryModule, 'root', () => [
      [edge('./parent', parentModule, [])],
      () => {},
      []
    ])
    registry.bootNative(parentModule, [rootModule])
    registry.bootFactory(rootModule, 'root', () => [[], () => {}, []])
    expect(() =>
      planBoot({ entryModule, sources: [{ id: rootModule, kind: 'root' }], registry })
    ).toThrow(/parent\.tsx.*isolated build/)
    expect(planBoot({ entryModule, sources: [], registry }).omega).toEqual(new Set([entryModule]))
  })

  it('refuses a guarded boot that must evaluate a native-only parent of a root overlay', async () => {
    const overlay = rootOverlay()
    const { runtime, acks } = windowFixture(snapshot(9, [overlay], ['index']), 'index')
    runtime.bootFactory(entryModule, 'root', () => [
      [edge('./parent', parentModule, [])],
      () => {},
      []
    ])
    runtime.bootFactory(rootModule, 'root', () => [[], () => {}, ['value']])
    const loadNative = vi.fn(async () => {})
    const loadBoot = vi.fn(async () => {
      runInNewContext(
        bootNativeRegistration(parentModule, [edge('./store-root', rootModule, [])]),
        {
          __quirkyLocalModules: runtime
        }
      )
    })
    await runtime.bootstrap({ entry: 'index', module: entryModule }, loadNative, loadBoot)
    await settle()
    expect(loadBoot).toHaveBeenCalledOnce()
    expect(loadNative).not.toHaveBeenCalled()
    expect(acks).toEqual([
      expect.objectContaining({
        revision: 9,
        failedId: parentModule,
        error: expect.stringMatching(/parent\.tsx.*isolated build/)
      })
    ])
  })

  it('initializes a dependency in a different chunk without executing its native importer', async () => {
    const { runtime, commitFirstRender, acks } = windowFixture(snapshot(4, [], ['index']), 'index')
    const read = vi.fn()
    const native = vi.fn()
    runtime.bootFactory(entryModule, 'root', () => [
      [edge('./helper', helperModule, ['label'])],
      (_module, _exports, load) => read(load('./helper').label),
      []
    ])
    runtime.bootFactory(helperModule, 'helper', () => [
      [],
      (_module, exports) => {
        exports.label = 'ready'
      },
      ['label']
    ])
    runtime.provideLoader(helperModule, native)
    const booted = runtime.bootstrap(
      { entry: 'index', module: entryModule },
      native,
      async () => {}
    )
    await vi.waitFor(() => expect(read).toHaveBeenCalledWith('ready'))
    commitFirstRender()
    await booted
    expect(native).not.toHaveBeenCalled()
    expect(acks).toEqual([{ revision: 4 }])
  })

  it('defers a root overlay in a running window that its boot names, and ignores it otherwise', async () => {
    const { runtime, acks, offer } = windowFixture(snapshot(0), 'index')
    await runtime.bootstrap(
      { entry: 'index', module: entryModule },
      async () => {},
      async () => {}
    )
    offer(snapshot(7, [rootOverlay()], ['index']))
    await vi.waitFor(() => expect(acks.some(({ revision }) => revision === 7)).toBe(true))
    expect(acks.find(({ revision }) => revision === 7)).toMatchObject({
      deferred: true,
      error: expect.stringContaining(rootModule)
    })
    offer(snapshot(8, [rootOverlay(2)], ['popout']))
    await vi.waitFor(() => expect(acks.at(-1)).toEqual({ revision: 8 }))
  })

  it('keeps a running window on its code when its boot plan changes only a helper', async () => {
    const { runtime, acks, offer } = windowFixture(snapshot(0), 'index')
    await runtime.bootstrap(
      { entry: 'index', module: entryModule },
      async () => {},
      async () => {}
    )
    // a helper that reaches a protected root cannot apply live; only the reload starts it
    const helper = {
      ...rootOverlay(),
      id: helperModule,
      kind: 'helper',
      url: 'quirky-local-module://artifact/v1/helper.js'
    }
    offer(snapshot(7, [helper], ['index']))
    await vi.waitFor(() => expect(acks.some(({ revision }) => revision === 7)).toBe(true))
    expect(acks.find(({ revision }) => revision === 7)).toMatchObject({
      deferred: true,
      error: expect.stringContaining(`start plan ${plan}`)
    })
  })
})
