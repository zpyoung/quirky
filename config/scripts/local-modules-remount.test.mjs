import { afterEach, describe, expect, it, vi } from 'vitest'
import { startLocalModules } from '../module-lab/runtime.js'

vi.mock('../module-lab/style-runtime.js', () => ({
  activateModuleStyles: vi.fn(),
  async stageStyles() {
    return { commit() {}, discard() {} }
  }
}))

const moduleId = (name) => `src/renderer/src/${name}.tsx`
const snapshot = (revision, modules = [], remount) => ({
  revision,
  modules,
  chatOverride: false,
  ...(remount ? { remount } : {})
})

function source(id, version, kind) {
  return {
    id,
    kind,
    imports: [],
    bindingId: id.split('/').at(-1).split('.')[0],
    digest: version.toString(16).padStart(64, '0'),
    url: `quirky-local-module://artifact/v${version}/${id.split('/').at(-1)}.js`
  }
}

// mirrors React Refresh: a family is stale (remounted) when its hook key changes or forceReset is set
function createRefresh(onStale) {
  const families = new Map()
  const signatures = new Map()
  let pending = []
  return {
    families,
    signatures,
    injectIntoGlobalHook() {},
    count: () => families.size,
    register(type, key) {
      const family = families.get(key)
      if (!family) {
        families.set(key, { key, current: type })
      } else if (family.current !== type) {
        pending.push([family, type])
      }
    },
    createSignatureFunctionForTransform:
      () =>
      (type, key, forceReset = false) => {
        signatures.set(type, { key, forceReset })
        return type
      },
    performReactRefresh() {
      const stale = new Set()
      const updated = new Set()
      for (const [family, next] of pending) {
        const before = signatures.get(family.current)
        const after = signatures.get(next)
        family.current = next
        if (before?.key === after?.key && !after?.forceReset) {
          updated.add(family)
        } else {
          stale.add(family)
        }
      }
      pending = []
      onStale([...stale].map((family) => family.key))
      return { updatedFamilies: updated, staleFamilies: stale }
    }
  }
}

const hosts = []
afterEach(() => {
  for (const host of hosts.splice(0)) {
    host.dispatchEvent(new Event('pagehide'))
  }
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function fixture(onStale = () => {}, document = {}) {
  const scripts = []
  const acks = []
  let listen
  let offered = snapshot(0)
  const host = new EventTarget()
  host.document = Object.assign(document, {
    currentScript: undefined,
    createElement: () => ({ dataset: {}, remove() {} }),
    head: { append: (script) => scripts.push(script) }
  })
  host.reportError = vi.fn()
  host.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { onCommitFiberRoot: vi.fn() }
  host.api = {
    localModules: {
      snapshot: async () => offered,
      onSnapshot(listener) {
        listen = listener
        return () => {}
      },
      acknowledge: (ack) => acks.push(ack)
    }
  }
  vi.stubGlobal('window', host)
  hosts.push(host)
  const refresh = createRefresh(onStale)
  const runtime = startLocalModules(refresh)
  return {
    host,
    refresh,
    runtime,
    mount(root) {
      host.__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot(1, root)
    },
    offer(next) {
      offered = next
      listen?.(next)
    },
    ack: (revision) =>
      vi.waitFor(() => {
        const ack = acks.find((entry) => entry.revision === revision)
        expect(ack).toBeDefined()
        return ack
      }),
    async deliver(entry, factory, exports) {
      const script = await vi.waitFor(() => {
        const found = scripts.find(({ src, onload }) => src === entry.url && onload)
        expect(found).toBeDefined()
        return found
      })
      host.document.currentScript = script
      try {
        runtime.define(entry.id, [], factory, exports)
      } finally {
        host.document.currentScript = undefined
      }
      script.onload()
    }
  }
}

function installFamilies(runtime, id, signatures) {
  const types = {}
  for (const [name, signature] of Object.entries(signatures)) {
    types[name] = function Installed() {
      return name
    }
    runtime.signatures(id)()(types[name], signature)
    runtime.register(types[name], `${id} ${name}`, id)
  }
  runtime.provide(id, () => types)
  runtime.baseline(id, 'component', [], familyFactory(signatures), Object.keys(types))
  runtime.loaded(id, [])
  return types
}

function familyFactory(signatures) {
  return (_module, exports, _require, register, sign) => {
    for (const [name, signature] of Object.entries(signatures)) {
      exports[name] = function Patched() {
        return name
      }
      sign()(exports[name], signature)
      register(exports[name], name)
    }
  }
}

const fiber = (type, child = null, sibling = null, stateNode = null) => ({
  type,
  child,
  sibling,
  stateNode
})

describe('approved remount of a changed hook signature', () => {
  it('fails the revision without approval so main can stage a remount plan', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { runtime, refresh, offer, deliver, ack } = fixture()
    const id = moduleId('draft')
    const types = installFamilies(runtime, id, {
      Draft: 'useState{text}',
      Sidebar: 'useState{open}'
    })
    const next = source(id, 1, 'component')
    offer(snapshot(1, [next]))
    await deliver(next, familyFactory({ Draft: 'useRef{text}', Sidebar: 'useState{open}' }), [
      'Draft',
      'Sidebar'
    ])
    expect(await ack(1)).toMatchObject({
      failedId: id,
      error: expect.stringContaining('Hook signature changed')
    })
    expect(refresh.families.get(`${id} Draft`).current).toBe(types.Draft)
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining('[local modules] remounted'))
  })

  it('remounts only the changed family, counting portal instances, and keeps a sibling family live', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const states = new Map([
      ['Draft', 'typed text'],
      ['Sidebar', 'open']
    ])
    const { runtime, refresh, mount, offer, deliver, ack } = fixture((keys) => {
      for (const key of keys) {
        states.delete(key.split(' ').at(-1))
      }
    })
    const id = moduleId('draft')
    const types = installFamilies(runtime, id, {
      Draft: 'useState{text}',
      Sidebar: 'useState{open}'
    })
    const portalled = fiber(types.Draft)
    const portal = fiber(undefined, portalled, fiber(types.Sidebar))
    mount({ current: { child: fiber(types.Draft, null, portal) } })

    const next = source(id, 1, 'component')
    offer(snapshot(1, [next], [id]))
    await deliver(next, familyFactory({ Draft: 'useRef{text}', Sidebar: 'useState{open}' }), [
      'Draft',
      'Sidebar'
    ])

    expect(await ack(1)).toEqual({ revision: 1 })
    expect(states.has('Draft')).toBe(false)
    expect(states.get('Sidebar')).toBe('open')
    expect(refresh.signatures.get(refresh.families.get(`${id} Draft`).current).forceReset).toBe(
      true
    )
    expect(refresh.families.get(`${id} Sidebar`).current).not.toBe(types.Sidebar)
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('[local modules] remounted 2 instances')
    )
  })

  it('still fails a changed hook signature outside a component module', async () => {
    const { runtime, offer, deliver, ack } = fixture()
    const id = moduleId('use-draft')
    const hook = function useDraft() {}
    runtime.signatures(id)()(hook, 'useState{text}')
    runtime.provide(id, () => ({ useDraft: hook }))
    const factory = (signature) => (_module, exports, _require, _register, sign) => {
      exports.useDraft = function useDraft() {}
      sign()(exports.useDraft, signature)
    }
    runtime.baseline(id, 'helper', [], factory('useState{text}'), ['useDraft'])
    runtime.loaded(id, [])

    const next = source(id, 1, 'helper')
    offer(snapshot(1, [next], [id]))
    await deliver(next, factory('useRef{text}'), ['useDraft'])
    expect(await ack(1)).toMatchObject({
      failedId: id,
      error: expect.stringContaining('Hook signature changed')
    })
  })

  it('restores focus, selection and scroll by stable selector after the remount', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const scroller = { id: 'draft-scroll', scrollTop: 40, parentElement: null }
    const box = {
      nodeType: 1,
      scrollTop: 0,
      parentElement: scroller,
      contains: (node) => node === box || node === input
    }
    const input = {
      id: 'draft-input',
      scrollTop: 0,
      parentElement: box,
      selectionStart: 2,
      selectionEnd: 4
    }
    const replacement = {
      id: 'draft-input',
      focus: vi.fn(function focus() {
        document.activeElement = this
      }),
      setSelectionRange: vi.fn()
    }
    const elements = new Map([
      ['[id="draft-input"]', input],
      ['[id="draft-scroll"]', scroller]
    ])
    const document = { activeElement: input, body: {}, querySelector: (key) => elements.get(key) }
    const { runtime, mount, offer, deliver, ack } = fixture(() => {
      document.activeElement = document.body
      scroller.scrollTop = 0
      elements.set('[id="draft-input"]', replacement)
    }, document)
    const id = moduleId('draft')
    const types = installFamilies(runtime, id, { Draft: 'useState{text}' })
    mount({ current: { child: fiber(types.Draft, fiber('input', null, null, box)) } })

    const next = source(id, 1, 'component')
    offer(snapshot(1, [next], [id]))
    await deliver(next, familyFactory({ Draft: 'useRef{text}' }), ['Draft'])

    expect(await ack(1)).toEqual({ revision: 1 })
    expect(replacement.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(replacement.setSelectionRange).toHaveBeenCalledWith(2, 4)
    expect(document.activeElement).toBe(replacement)
    expect(scroller.scrollTop).toBe(40)
  })

  it('requires consent for forceReset on a re-created family with the same hook signature', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const states = new Map([['Draft', 'typed text']])
    const { runtime, refresh, mount, offer, deliver, ack } = fixture((keys) => {
      for (const key of keys) {
        states.delete(key.split(' ').at(-1))
      }
    })
    const id = moduleId('draft')
    const types = installFamilies(runtime, id, { Draft: 'useState{text}' })
    mount({ current: { child: fiber(types.Draft) } })
    const factory = (_module, exports, _require, register, sign) => {
      exports.Draft = function Patched() {
        return 'Draft'
      }
      sign()(exports.Draft, 'useState{text}', true)
      register(exports.Draft, 'Draft')
    }

    const unapproved = source(id, 1, 'component')
    offer(snapshot(1, [unapproved]))
    await deliver(unapproved, factory, ['Draft'])
    expect(await ack(1)).toMatchObject({
      failedId: id,
      error: expect.stringContaining('Hook signature changed')
    })
    expect(refresh.families.get(`${id} Draft`).current).toBe(types.Draft)
    expect(states.get('Draft')).toBe('typed text')
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining('[local modules] remounted'))

    const approved = source(id, 2, 'component')
    offer(snapshot(2, [approved], [id]))
    await deliver(approved, factory, ['Draft'])
    expect(await ack(2)).toEqual({ revision: 2 })
    const approvedType = refresh.families.get(`${id} Draft`).current
    expect(approvedType).not.toBe(types.Draft)
    expect(refresh.signatures.get(approvedType)).toEqual({
      key: 'useState{text}',
      forceReset: true
    })
    expect(states.has('Draft')).toBe(false)
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('[local modules] remounted 1 instance')
    )
  })
})

describe('module-scope lazy components', () => {
  it('refreshes a module that re-creates a lazy component family in place', async () => {
    const stale = []
    const { runtime, refresh, offer, deliver, ack } = fixture((keys) => stale.push(...keys))
    const id = moduleId('background')
    // the shape React.lazy returns; every evaluation of the module creates a new one
    const lazyPanel = () => ({ $$typeof: Symbol.for('react.lazy'), _payload: {}, _init() {} })
    installFamilies(runtime, id, { Draft: 'useState{text}' })
    runtime.register(lazyPanel(), `${id} Panel`, id)
    const next = source(id, 1, 'component')
    const replacement = lazyPanel()
    offer(snapshot(1, [next]))
    await deliver(
      next,
      (module, exports, require, register, sign) => {
        familyFactory({ Draft: 'useState{text}' })(module, exports, require, register, sign)
        register(replacement, 'Panel')
      },
      ['Draft']
    )
    expect(await ack(1)).toEqual({ revision: 1 })
    expect(stale).toEqual([])
    expect(refresh.families.get(`${id} Panel`).current).toBe(replacement)
  })
})
