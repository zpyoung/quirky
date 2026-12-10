import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { z } from 'zod'

const {
  start,
  stop,
  initialize,
  clear,
  createTab,
  listTabs,
  run,
  readTabs,
  selectPage,
  resolveTargetPage,
  describeTab
} = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  initialize: vi.fn(),
  clear: vi.fn(),
  createTab: vi.fn(),
  listTabs: vi.fn(),
  run: vi.fn(),
  readTabs: vi.fn(),
  selectPage: vi.fn(),
  resolveTargetPage: vi.fn(),
  describeTab: vi.fn()
}))
vi.mock('./external-chromium-browser-session', () => ({
  ExternalChromiumBrowserSession: class {
    start = start
    stop = stop
    run = run
    readTabs = readTabs
    selectPage = selectPage
  }
}))
vi.mock('./external-chromium-tab-registry', () => ({
  ExternalChromiumTabRegistry: class {
    initialize = initialize
    clear = clear
    createTab = createTab
    listTabs = listTabs
    resolveTargetPage = resolveTargetPage
    describeTab = describeTab
  }
}))

import { ExternalChromiumBrowserProcess } from './external-chromium-browser-process'
import { startQuirkydBrowserProvider } from './quirkyd-browser-startup'
import { resolveQuirkydBrowserProvider } from './quirkyd-browser-provider'
import {
  createRuntimeBrowserCommands,
  setRuntimeBrowserCommandsFactory
} from '../runtime/runtime-browser-commands-factory'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/browser-command-contracts'
import { RuntimeBrowserPageRegistry } from '../runtime/runtime-browser-page-registry'

vi.mock('./quirkyd-browser-provider', () => ({ resolveQuirkydBrowserProvider: vi.fn() }))
afterEach(() => setRuntimeBrowserCommandsFactory(null))

describe('external Chromium startup cancellation', () => {
  beforeEach(() => vi.resetAllMocks())

  it('does not publish a session that resolves after cancellation and permits cleanup', async () => {
    const controller = new AbortController()
    start.mockImplementation(async () => {
      controller.abort()
      return 'tab-live'
    })
    const browser = new ExternalChromiumBrowserProcess(
      '/opt/quirky/agent-browser',
      { executablePath: '/opt/quirky/chromium', provider: 'chromium' },
      '/state'
    )
    await expect(browser.start(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(start).toHaveBeenCalledWith(controller.signal)
    expect(initialize).not.toHaveBeenCalled()
    expect(browser.isAvailable()).toBe(false)
    await browser.stop()
    expect(stop).toHaveBeenCalledWith()
    expect(clear).toHaveBeenCalledOnce()
  })
})

it('forwards tab commands through startup to the Chromium provider', async () => {
  const browser = new ExternalChromiumBrowserProcess(
    '/opt/quirky/agent-browser',
    { executablePath: '/opt/quirky/chromium', provider: 'chromium' },
    '/state'
  )
  await browser.start()
  vi.mocked(resolveQuirkydBrowserProvider).mockResolvedValueOnce({
    kind: 'chromium',
    factory: (commandHost) => browser.createCommands(commandHost),
    isAvailable: () => browser.isAvailable(),
    stop: () => browser.stop()
  })
  const startup = startQuirkydBrowserProvider({ userDataPath: '/state' })
  await startup.ready
  try {
    // The runtime that composes the provider owns a page registry, which startup consults.
    const host: RuntimeBrowserCommandHost = Object.assign(Object.create(null), {
      getRuntimeBrowserPageRegistry: () => new RuntimeBrowserPageRegistry()
    })
    const commands = createRuntimeBrowserCommands(host)
    const params = { worktree: 'wt-a', placement: { kind: 'server' } as const }
    createTab.mockResolvedValueOnce({ browserPageId: 'page-a' })
    listTabs.mockResolvedValueOnce({ tabs: [] })
    await expect(commands.browserTabCreate(params)).resolves.toEqual({ browserPageId: 'page-a' })
    await expect(commands.browserTabList({ worktree: 'wt-a' })).resolves.toEqual({ tabs: [] })
    expect(createTab).toHaveBeenCalledWith(host, params)
    expect(listTabs).toHaveBeenCalledWith(host, { worktree: 'wt-a' })
    const providerCommands = browser.createCommands(host)
    expect('browserTabList' in providerCommands).toBe(true)
    expect('then' in providerCommands).toBe(false)
    expect(Symbol.iterator in providerCommands).toBe(false)
  } finally {
    await startup.stop()
  }
})

it('deletes only the named cookie over the selected Chromium page session', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  try {
    const ready = Promise.withResolvers<void>()
    server.once('listening', ready.resolve)
    server.once('error', ready.reject)
    await ready.promise
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a local DevTools socket')
    }
    const Request = z.object({
      id: z.number(),
      method: z.string(),
      params: z.record(z.string(), z.unknown()).optional(),
      sessionId: z.string().optional()
    })
    const deleted: unknown[] = []
    server.on('connection', (socket) => {
      socket.on('message', (message) => {
        const { id, method, params, sessionId } = Request.parse(JSON.parse(message.toString()))
        const result =
          method === 'Target.attachToTarget' && params?.targetId === 'target-a'
            ? { sessionId: 'correct-page' }
            : method === 'Network.getAllCookies' && sessionId === 'correct-page'
              ? {
                  cookies: [
                    { name: 'sid', domain: '.example.test', path: '/' },
                    { name: 'keep', domain: 'app.example.test', path: '/' },
                    { name: 'sid', domain: 'different.test', path: '/' }
                  ]
                }
              : method === 'Network.deleteCookies' && sessionId === 'correct-page'
                ? (deleted.push(params), {})
                : undefined
        socket.send(
          JSON.stringify(
            result === undefined
              ? { id, error: { message: 'wrong target or method' } }
              : { id, result }
          )
        )
      })
    })
    run.mockImplementation(async (args: string[]) => {
      if (args.join(' ') !== 'get cdp-url') {
        throw new Error('Only an endpoint lookup is allowed through agent-browser')
      }
      return { cdpUrl: `ws://127.0.0.1:${address.port}/devtools/browser/fixture` }
    })
    readTabs.mockResolvedValue([
      { tabId: 't2', targetId: 'target-other', url: 'https://different.test/' },
      { tabId: 't1', targetId: 'target-a', url: 'https://app.example.test/' }
    ])
    resolveTargetPage.mockResolvedValue({ agentPageId: 't1', publicPageId: 'page-a' })
    describeTab.mockResolvedValue({ browserPageId: 'page-a' })
    const browser = new ExternalChromiumBrowserProcess(
      '/opt/quirky/agent-browser',
      { executablePath: '/opt/quirky/chromium', provider: 'chromium' },
      '/state'
    )
    const commandHost: RuntimeBrowserCommandHost = Object.create(null)
    const commands = browser.createCommands(commandHost)
    await expect(commands.browserCookieDelete({ page: 'page-a', name: 'sid' })).resolves.toEqual({
      deleted: true
    })
    expect(deleted).toEqual([{ name: 'sid', domain: '.example.test', path: '/' }])
    await expect(
      commands.browserTabSetProfile({ page: 'page-a', profileId: 'default' })
    ).resolves.toEqual({ browserPageId: 'page-a', profileId: 'default', profileLabel: 'Default' })
  } finally {
    for (const socket of server.clients) {
      socket.terminate()
    }
    const closed = Promise.withResolvers<void>()
    server.close(() => closed.resolve())
    await closed.promise
  }
})
