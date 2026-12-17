import { ipcRenderer } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_MODULES_CHANNELS as channels,
  LOCAL_MODULES_STOCK_ENTRY_ARGUMENT
} from '../../shared/local-modules/control'
import { LOCAL_MODULE_TRANSITION_CHANNELS as transitionChannels } from '../../shared/local-modules/transition'
import { createLocalModulesBridge } from './local-modules-bridge'

const transport = vi.hoisted(() => ({ invoke: vi.fn(), send: vi.fn() }))

vi.mock('electron', async () => {
  // A static import would not be initialized for the hoisted mock.
  const { EventEmitter } = await import('node:events')
  return { ipcRenderer: Object.assign(new EventEmitter(), transport) }
})

const renderer = 'file:///Applications/Quirky%20Dev.app/Contents/Resources/app.asar/out/renderer/'
const entries = ['index.html', 'popout.html', 'space.html'] as const

function frame(entry: string) {
  return {
    isMainFrame: true,
    contextIsolated: true,
    argv: [`${LOCAL_MODULES_STOCK_ENTRY_ARGUMENT}${renderer}${entry}`]
  }
}

function bridge(entry: (typeof entries)[number], local = false) {
  const api = createLocalModulesBridge(frame(entry), `${renderer}${local ? 'local-' : ''}${entry}`)
  if (!api) {
    throw new Error(`Expected desktop bridge for ${entry}`)
  }
  return api
}

beforeEach(() => {
  ipcRenderer.removeAllListeners()
  transport.invoke.mockReset()
  transport.send.mockReset()
})

describe('local modules desktop preload', () => {
  it('does not expose capabilities to subframes, guests, or other documents', () => {
    const main = frame('index.html')
    const index = `${renderer}index.html`
    for (const [candidate, href] of [
      [{ ...main, isMainFrame: false }, index],
      [{ ...main, contextIsolated: false }, index],
      [{ ...main, argv: [] }, index],
      [main, 'https://localhost/index.html'],
      [main, index.replace('file:///', 'file://elsewhere/')],
      [main, 'file:///Users/guest/out/renderer/index.html'],
      [main, `${renderer}local-space.html`],
      [frame('preview.html'), `${renderer}preview.html`]
    ] as const) {
      expect(createLocalModulesBridge(candidate, href)).toBeUndefined()
    }
  })

  it('retains the index command across same-document URL changes, without accepting approval', async () => {
    const api = createLocalModulesBridge(
      frame('index.html'),
      `${renderer}index.html?reload=1#settings`
    )
    const request = { action: 'attach', root: '/worktree', selection: 'src/menu.tsx' } as const
    const approved = { ...request, approved: true }
    await api?.command?.(request)
    await expect(api?.command?.(approved)).rejects.toThrow()
    expect(transport.invoke.mock.calls).toEqual([[channels.command, request]])
    expect(api?.snapshot).toBeUndefined()
  })

  it.each(['popout.html', 'space.html'] as const)(
    'lets a local %s reconcile a snapshot without exposing commands',
    async (entry) => {
      const api = bridge(entry, true)
      const initial = { revision: 3, modules: [], chatOverride: false }
      transport.invoke.mockResolvedValueOnce(initial)
      await expect(api.snapshot?.()).resolves.toEqual(initial)
      expect(api.command).toBeUndefined()
    }
  )

  it('unsubscribes one popout snapshot consumer without breaking others or exposing the IPC event', () => {
    const api = bridge('popout.html', true)
    const first = vi.fn()
    const second = vi.fn()
    const offFirst = api.onSnapshot?.(first)
    const offSecond = api.onSnapshot?.(second)
    const initial = { revision: 3, modules: [], chatOverride: false }
    const next = { ...initial, revision: 4 }
    const ipcEvent = { sender: ipcRenderer }
    ipcRenderer.emit(channels.snapshotChanged, ipcEvent, initial)
    offFirst?.()
    offFirst?.()
    ipcRenderer.emit(channels.snapshotChanged, ipcEvent, next)
    offSecond?.()
    ipcRenderer.emit(channels.snapshotChanged, ipcEvent, { ...next, revision: 5 })
    expect(first.mock.calls).toEqual([[initial]])
    expect(second.mock.calls).toEqual([[initial], [next]])
  })

  it('distinguishes attributed failures from deferred revisions without accepting a window ID', () => {
    const api = bridge('space.html', true)
    const failure = {
      revision: 3,
      error: 'The module could not be evaluated',
      failedId: 'src/renderer/src/components/Space.tsx'
    }
    const deferred = { revision: 4, error: 'The connected server is too old', deferred: true }
    const spoofed = { ...failure, windowId: 2 }
    expect(() => api.acknowledge?.(spoofed)).toThrow()
    expect(() => api.acknowledge?.({ revision: 3, failedId: failure.failedId })).toThrow()
    api.acknowledge?.(failure)
    api.acknowledge?.(deferred)
    expect(transport.send.mock.calls).toEqual([
      [channels.acknowledge, failure],
      [channels.acknowledge, deferred]
    ])
  })

  it.each(entries)(
    'delivers mode-transition requests to %s independently of other windows',
    (entry) => {
      const { transition } = bridge(entry)
      const onRequest = vi.fn()
      const remove = transition.onRequest(onRequest)
      const id = '3c4e2fd4-d3c8-4dc1-b969-959a50429cfe'
      const request = { id, phase: 'inspect' }
      const release = { id, phase: 'release' }
      const response = { id, blockers: ['An editor draft could not be backed up.'] }
      const ipcEvent = { sender: ipcRenderer }
      ipcRenderer.emit(transitionChannels.request, ipcEvent, { id })
      ipcRenderer.emit(transitionChannels.request, ipcEvent, request)
      transition.respond(response)
      ipcRenderer.emit(transitionChannels.request, ipcEvent, release)
      remove()
      ipcRenderer.emit(transitionChannels.request, ipcEvent, request)
      expect(onRequest.mock.calls).toEqual([[request], [release]])
      expect(transport.send.mock.calls).toEqual([[transitionChannels.response, response]])
    }
  )
})
