// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAT_VIEW_KIT_GLOBAL } from '../../../../shared/plugins/plugin-chat-view'
import type * as PluginChatViewImport from './plugin-chat-view-import'
import type { ReadyPluginChatView } from './plugin-chat-view-selection'

const importView = vi.hoisted(() => vi.fn())

vi.mock('./plugin-chat-view-import', () => ({ importPluginChatViewModule: importView }))
vi.mock('../chat-view-kit/chat-view-kit', () => ({
  CHAT_VIEW_KIT_MAJOR: 1,
  ChatHeader: () => null
}))

const { holdPluginChatViewStyle, loadPluginChatView } = await import('./plugin-chat-view-loader')

let next = 0

function entry(requires: string[], kitMajor = 1): ReadyPluginChatView {
  const entryUrl = `quirky-plugin-view://abc/${(next += 1)}.mjs`
  return {
    viewKey: 'lab.own/board',
    pluginKey: 'lab.own',
    pluginName: 'Own',
    viewId: 'board',
    title: 'Board',
    defaultFor: [],
    state: 'ready',
    kitMajor,
    view: {
      viewKey: 'lab.own/board',
      pluginKey: 'lab.own',
      title: 'Board',
      fingerprint: 'sha256-1',
      contentHash: 'abc',
      entryUrl,
      requires,
      defaultFor: []
    }
  }
}

// a block body: a returned mock would be run as this test's teardown
beforeEach(() => {
  importView.mockReset()
})

describe('loading a plugin view', () => {
  it('imports a view whose names are all here, and publishes what it reads them from', async () => {
    const ChatView = () => null
    importView.mockResolvedValue({ chatViewKit: 1, ChatView })
    const view = entry([
      'react#useState',
      'react#default',
      'react/jsx-runtime#jsx',
      '@quirky/plugin-sdk/chat-view#ChatHeader'
    ])

    await expect(loadPluginChatView(view)).resolves.toEqual({ ok: true, ChatView })
    expect(importView).toHaveBeenCalledWith(view.view.entryUrl)
    expect(Reflect.get(globalThis, CHAT_VIEW_KIT_GLOBAL)).toHaveProperty(['react', 'useState'])
  })

  it.each([
    ['a kit major this window lacks', entry([], 2)],
    ['a kit name this window lacks', entry(['@quirky/plugin-sdk/chat-view#useNewThing'])],
    ['a module this window does not supply', entry(['react-dom/client#*'])]
  ])('never imports a view that needs %s', async (_name, view) => {
    await expect(loadPluginChatView(view)).resolves.toMatchObject({
      ok: false,
      problem: { reason: 'contract-unsupported' }
    })
    expect(importView).not.toHaveBeenCalled()
  })

  it.each([
    ['exports no view', { chatViewKit: 1 }],
    ['was built for another kit', { chatViewKit: 2, ChatView: () => null }]
  ])('refuses a module that %s', async (_name, module) => {
    importView.mockResolvedValue(module)

    await expect(loadPluginChatView(entry([]))).resolves.toMatchObject({
      ok: false,
      problem: { reason: 'load-error' }
    })
  })

  it('imports a module that threw while loading again, past the module cache', async () => {
    const real = await vi.importActual<typeof PluginChatViewImport>('./plugin-chat-view-import')
    importView.mockImplementation(real.importPluginChatViewModule)
    // the trailing comment swallows whatever is added to the address
    const source = `if (!globalThis.__viewThrewOnce) {
  globalThis.__viewThrewOnce = true
  throw new Error('threw while loading')
}
export const chatViewKit = 1
export const ChatView = () => null
//`
    const view = entry([])
    view.view.entryUrl = `data:text/javascript,${encodeURIComponent(source)}`
    try {
      await expect(loadPluginChatView(view)).resolves.toMatchObject({
        ok: false,
        problem: { reason: 'load-error', detail: 'threw while loading' }
      })
      await expect(real.importPluginChatViewModule(view.view.entryUrl)).rejects.toThrow(
        'threw while loading'
      )
      await expect(loadPluginChatView(view)).resolves.toMatchObject({ ok: true })
    } finally {
      Reflect.deleteProperty(globalThis, '__viewThrewOnce')
    }
  })

  describe('whose module never finishes loading', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
    afterEach(() => vi.useRealTimers())

    /** The next import, which never settles by itself; `called` resolves once it is asked for. */
    function unfinishedImport() {
      const module = Promise.withResolvers<unknown>()
      const called = Promise.withResolvers<void>()
      importView.mockImplementationOnce(() => {
        called.resolve()
        return module.promise
      })
      return { finish: module.resolve, called: called.promise }
    }

    it('fails it after ten seconds, and imports another address the next time', async () => {
      const late = unfinishedImport()
      const view = entry([])
      const settled = vi.fn()
      const loading = loadPluginChatView(view).then(settled)
      await late.called

      await vi.advanceTimersByTimeAsync(9_999)
      expect(settled).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await loading
      expect(settled).toHaveBeenCalledWith({
        ok: false,
        problem: { reason: 'load-error', detail: 'The view did not finish loading in 10 seconds' }
      })

      late.finish({ chatViewKit: 1, ChatView: () => null })
      const ChatView = () => null
      importView.mockResolvedValue({ chatViewKit: 1, ChatView })
      await expect(loadPluginChatView(view)).resolves.toEqual({ ok: true, ChatView })
      expect(importView).toHaveBeenLastCalledWith(`${view.view.entryUrl}?attempt=1`)
    })

    it('drops its timer once nothing waits for the view', async () => {
      const { called } = unfinishedImport()
      const closed = new AbortController()
      void loadPluginChatView(entry([]), closed.signal)
      await called
      expect(vi.getTimerCount()).toBe(1)

      closed.abort()

      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('whose stylesheet never loads', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
    })

    it('fails the wait after ten seconds, and stops waiting once released', async () => {
      // never attached, so the browser never loads it
      vi.spyOn(document.head, 'append').mockImplementation(() => undefined)
      const style = holdPluginChatViewStyle('quirky-plugin-view://abc/slow.css')
      const failed = vi.fn()
      void style.loaded.catch(failed)

      await vi.advanceTimersByTimeAsync(9_999)
      expect(failed).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(failed).toHaveBeenCalledOnce()
      style.release()

      holdPluginChatViewStyle('quirky-plugin-view://abc/slow.css').release()
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  it('keeps a stylesheet until its last holder lets go', () => {
    const url = 'quirky-plugin-view://abc/view.css'
    const links = () => document.head.querySelectorAll('link[data-plugin-chat-view]').length

    const first = holdPluginChatViewStyle(url)
    const second = holdPluginChatViewStyle(url)
    expect(links()).toBe(1)

    first.release()
    first.release()
    expect(links()).toBe(1)
    second.release()
    expect(links()).toBe(0)
  })
})
