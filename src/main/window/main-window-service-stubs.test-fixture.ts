import { EventEmitter } from 'node:events'
import { vi } from 'vitest'
import type { RuntimeNotifier } from '../runtime/runtime-notifier-contract'

type MockFn = ReturnType<typeof vi.fn>

type WindowEventsStub = Pick<EventEmitter, 'emit' | 'off' | 'removeListener'> & {
  on: MockFn
  once: MockFn
}

export type MainWindowStub = WindowEventsStub & {
  id: number
  isDestroyed: MockFn
  webContents: WindowEventsStub & {
    id: number
    getURL: MockFn
    isDestroyed: MockFn
    isLoadingMainFrame: MockFn
    send?: MockFn
    reload?: MockFn
    session: {
      setPermissionRequestHandler: MockFn
      setPermissionCheckHandler: MockFn
    }
  }
}

type RuntimeStub = {
  attachWindow: MockFn
  setNotifier: ReturnType<typeof vi.fn<(notifier: RuntimeNotifier | null) => void>>
  markRendererReloading: MockFn
  markRendererReloadCancelled: MockFn
  markGraphReloadFailed: MockFn
  markGraphUnavailable: MockFn
}

function createWindowEventsStub(): WindowEventsStub {
  return Object.assign(new EventEmitter(), {
    on: vi.fn(EventEmitter.prototype.on),
    once: vi.fn(EventEmitter.prototype.once)
  })
}

export function createMainWindowServiceStub(
  permissionHandlers: {
    setPermissionRequestHandler: MockFn
    setPermissionCheckHandler: MockFn
  },
  extraWebContents: { isLoadingMainFrame?: MockFn; on?: MockFn; send?: MockFn } = {}
): MainWindowStub {
  return Object.assign(createWindowEventsStub(), {
    id: 1,
    isDestroyed: vi.fn(() => false),
    webContents: Object.assign(createWindowEventsStub(), {
      id: 1,
      getURL: vi.fn(() => 'file:///opt/quirky/renderer/index.html'),
      isDestroyed: vi.fn(() => false),
      isLoadingMainFrame: vi.fn(() => true),
      reload: vi.fn(),
      session: permissionHandlers,
      ...extraWebContents
    })
  })
}

export function createRuntime(): RuntimeStub {
  return {
    attachWindow: vi.fn(),
    setNotifier: vi.fn<(notifier: RuntimeNotifier | null) => void>(),
    markRendererReloading: vi.fn(),
    markRendererReloadCancelled: vi.fn(),
    markGraphReloadFailed: vi.fn(),
    markGraphUnavailable: vi.fn()
  }
}

export function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((next) => {
    resolve = next
  })
  return { promise, resolve }
}
