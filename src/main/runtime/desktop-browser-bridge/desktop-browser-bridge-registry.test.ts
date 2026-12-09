import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  DESKTOP_BROWSER_BRIDGE_TAB_ANNOTATIONS_CAPABILITY,
  type DesktopBrowserBridgeEvent
} from '../../../shared/desktop-browser-bridge-protocol'
import { DESKTOP_BROWSER_BRIDGE_FILE_TRANSFER_CAPABILITY } from '../../../shared/desktop-browser-bridge-file-transfer-protocol'
import {
  DesktopBrowserBridgeRegistry,
  MAX_PENDING_PER_ATTACHMENT
} from './desktop-browser-bridge-registry'
import { routeDesktopBrowserBridgeRpc } from './desktop-browser-bridge-route'

describe('--expect-url through the desktop bridge', () => {
  const route = (registry: DesktopBrowserBridgeRegistry) =>
    routeDesktopBrowserBridgeRpc({
      method: 'browser.click',
      params: { page: 'page-1', element: '@e1', expectUrl: 'https://example.com/a' },
      caller: { kind: 'local-cli' },
      hostEnabled: true,
      registry,
      localBrowserAvailable: true,
      resolveWorkspace: async (selector) => ({ id: selector })
    })

  it('refuses when the desktop commands would go to cannot enforce it', async () => {
    const registry = new DesktopBrowserBridgeRegistry()
    const emit = vi.fn()
    registry.attach({ connectionId: 'new', pairedDeviceId: 'd', enforcesExpectUrl: true, emit })
    registry.attach({ connectionId: 'old', pairedDeviceId: 'd', emit })

    await expect(route(registry)).rejects.toMatchObject({ code: 'browser_expect_url_unsupported' })
    expect(emit).not.toHaveBeenCalled()
  })

  it('checks the desktop left after resolving the workspace, not the one before', async () => {
    const registry = new DesktopBrowserBridgeRegistry()
    const olderEmit = vi.fn()
    registry.attach({ connectionId: 'old', pairedDeviceId: 'd', emit: olderEmit })
    const newer = registry.attach({
      connectionId: 'new',
      pairedDeviceId: 'd',
      enforcesExpectUrl: true,
      emit: vi.fn()
    })

    await expect(
      routeDesktopBrowserBridgeRpc({
        method: 'browser.click',
        params: { worktree: 'wt', element: '@e1', expectUrl: 'https://example.com/a' },
        caller: { kind: 'local-cli' },
        hostEnabled: true,
        registry,
        localBrowserAvailable: true,
        resolveWorkspace: async (selector) => {
          newer.detach()
          return { id: selector }
        }
      })
    ).rejects.toMatchObject({ code: 'browser_expect_url_unsupported' })
    expect(olderEmit).not.toHaveBeenCalled()
  })

  it('forwards it to a desktop that enforces it and keeps the mismatch diagnostics', async () => {
    const registry = new DesktopBrowserBridgeRegistry()
    const events: DesktopBrowserBridgeEvent[] = []
    const { attachmentId } = registry.attach({
      connectionId: 'c',
      pairedDeviceId: 'd',
      enforcesExpectUrl: true,
      emit: (event) => events.push(event)
    })

    const routing = route(registry)
    await vi.waitFor(() => expect(events).toHaveLength(1))
    const [request] = events
    expect(request).toMatchObject({
      type: 'request',
      params: { expectUrl: 'https://example.com/a' }
    })
    const data = { expectedUrl: 'https://example.com/a', actualUrl: 'https://example.com/b' }
    registry.settle(
      { connectionId: 'c', pairedDeviceId: 'd' },
      {
        attachmentId,
        requestId: request.type === 'request' ? request.requestId : '',
        ok: false,
        error: { code: 'browser_expected_url_mismatch', message: 'moved', data }
      }
    )

    await expect(routing).rejects.toMatchObject({ code: 'browser_expected_url_mismatch', data })
  })
})

describe('tab annotations through the desktop bridge', () => {
  it('never sends them to an older desktop, which would drop its whole bridge', async () => {
    const registry = new DesktopBrowserBridgeRegistry()
    const emit = vi.fn(() => {
      throw new Error('unsupported request')
    })
    registry.attach({
      connectionId: 'new',
      pairedDeviceId: 'd',
      capabilities: [DESKTOP_BROWSER_BRIDGE_TAB_ANNOTATIONS_CAPABILITY],
      emit
    })
    registry.attach({ connectionId: 'old', pairedDeviceId: 'd', emit })

    await expect(
      routeDesktopBrowserBridgeRpc({
        method: 'browser.tabAnnotations',
        params: { page: 'page-1' },
        caller: { kind: 'local-cli' },
        hostEnabled: true,
        registry,
        localBrowserAvailable: false,
        resolveWorkspace: async (selector) => ({ id: selector })
      })
    ).rejects.toMatchObject({ code: 'desktop_browser_bridge_not_forwarded' })
    expect(emit).not.toHaveBeenCalled()
  })
})

describe('DesktopBrowserBridgeRegistry', () => {
  it('keeps waiting commands under what one desktop socket can answer at once', async () => {
    const registry = new DesktopBrowserBridgeRegistry()
    registry.attach({ connectionId: 'c', pairedDeviceId: 'd', emit: () => {} })
    const waiting = Array.from({ length: MAX_PENDING_PER_ATTACHMENT }, () =>
      registry.forward({ method: 'browser.snapshot', params: {} }, { timeoutMs: 60_000 })
    )
    for (const pending of waiting) {
      pending.catch(() => {})
    }

    await expect(
      registry.forward({ method: 'browser.snapshot', params: {} }, { timeoutMs: 60_000 })
    ).rejects.toMatchObject({ code: 'browser_busy' })
    expect(MAX_PENDING_PER_ATTACHMENT).toBeLessThan(32)
  })

  it('gives the desktop a deadline that ends before quirkyd stops waiting', () => {
    const registry = new DesktopBrowserBridgeRegistry()
    const events: DesktopBrowserBridgeEvent[] = []
    registry.attach({ connectionId: 'c', pairedDeviceId: 'd', emit: (event) => events.push(event) })

    registry.forward({ method: 'browser.click', params: {} }, { timeoutMs: 60_000 }).catch(() => {})

    expect(events[0]).toMatchObject({ type: 'request', timeoutMs: 50_000 })
  })

  it('tells a cancel-capable desktop to drop a command the CLI cancelled', async () => {
    const registry = new DesktopBrowserBridgeRegistry()
    const events: DesktopBrowserBridgeEvent[] = []
    registry.attach({
      connectionId: 'c',
      pairedDeviceId: 'd',
      acceptsCancel: true,
      emit: (event) => events.push(event)
    })
    const cli = new AbortController()

    const pending = registry.forward(
      { method: 'browser.click', params: {} },
      { timeoutMs: 60_000, signal: cli.signal }
    )
    cli.abort()

    await expect(pending).rejects.toMatchObject({ code: 'browser_aborted' })
    const sent = events[0]
    expect(sent?.type).toBe('request')
    expect(events[1]).toEqual({
      type: 'cancel',
      requestId: sent?.type === 'request' ? sent.requestId : ''
    })
  })

  it('never sends a cancel to an older desktop, which would drop its attachment on it', async () => {
    const registry = new DesktopBrowserBridgeRegistry()
    const events: DesktopBrowserBridgeEvent[] = []
    registry.attach({ connectionId: 'c', pairedDeviceId: 'd', emit: (event) => events.push(event) })
    const cli = new AbortController()

    const pending = registry.forward(
      { method: 'browser.click', params: {} },
      { timeoutMs: 60_000, signal: cli.signal }
    )
    cli.abort()

    await expect(pending).rejects.toMatchObject({ code: 'browser_aborted' })
    expect(events.map((event) => event.type)).toEqual(['request'])
  })

  it('cancels on the desktop when quirkyd stops waiting at its deadline', async () => {
    vi.useFakeTimers()
    try {
      const registry = new DesktopBrowserBridgeRegistry()
      const events: DesktopBrowserBridgeEvent[] = []
      registry.attach({
        connectionId: 'c',
        pairedDeviceId: 'd',
        acceptsCancel: true,
        emit: (event) => events.push(event)
      })
      const pending = registry.forward(
        { method: 'browser.click', params: {} },
        { timeoutMs: 60_000 }
      )
      pending.catch(() => {})

      await vi.advanceTimersByTimeAsync(60_000)

      await expect(pending).rejects.toMatchObject({ code: 'browser_timeout' })
      expect(events.map((event) => event.type)).toEqual(['request', 'cancel'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('desktop browser bridge file authority', () => {
  const caller = { connectionId: 'c', pairedDeviceId: 'device' }

  async function hostFixture(
    run: (fixtures: {
      root: string
      registry: DesktopBrowserBridgeRegistry
      attachmentId: string
      next: () => Promise<Extract<DesktopBrowserBridgeEvent, { type: 'request' }>>
    }) => Promise<void>
  ) {
    const root = await mkdtemp(join(tmpdir(), 'quirky-browser-bridge-'))
    const registry = new DesktopBrowserBridgeRegistry()
    const delivered =
      Promise.withResolvers<Extract<DesktopBrowserBridgeEvent, { type: 'request' }>>()
    const attachment = registry.attach({
      ...caller,
      capabilities: [DESKTOP_BROWSER_BRIDGE_FILE_TRANSFER_CAPABILITY],
      emit: (event) => {
        if (event.type === 'request') {
          delivered.resolve(event)
        }
      }
    })
    try {
      await run({
        root,
        registry,
        attachmentId: attachment.attachmentId,
        next: () => delivered.promise
      })
    } finally {
      attachment.detach()
      await rm(root, { recursive: true, force: true })
    }
  }

  function route(
    registry: DesktopBrowserBridgeRegistry,
    method: string,
    params: Record<string, unknown>
  ) {
    return routeDesktopBrowserBridgeRpc({
      method,
      params,
      registry,
      caller: { kind: 'local-cli' },
      hostEnabled: true,
      localBrowserAvailable: false,
      resolveWorkspace: async (id) => ({ id })
    })
  }

  it('reads only the files named by a live upload and only for the intended desktop socket', async () => {
    await hostFixture(async ({ root, registry, attachmentId, next }) => {
      const allowed = join(root, 'allowed.txt')
      const other = join(root, 'other.txt')
      await writeFile(allowed, 'upload me')
      await writeFile(other, 'not requested')
      const command = route(registry, 'browser.upload', {
        page: 'p',
        element: '#file',
        files: [allowed]
      })
      void command.catch(() => undefined)
      const { requestId } = await next()
      const input = { attachmentId, requestId, path: allowed, offset: 0, length: 40 }
      await expect(registry.readHostFile(caller, input)).resolves.toMatchObject({
        contentBase64: Buffer.from('upload me').toString('base64'),
        eof: true
      })
      await expect(registry.readHostFile(caller, { ...input, path: other })).rejects.toThrow(
        'desktop_browser_bridge_file_not_granted'
      )
      await expect(
        registry.readHostFile({ ...caller, connectionId: 'other-socket' }, input)
      ).rejects.toThrow('desktop_browser_bridge_file_not_granted')
      registry.settle(caller, { attachmentId, requestId, ok: true, result: { uploaded: 1 } })
      await command
      await expect(registry.readHostFile(caller, input)).rejects.toThrow(
        'desktop_browser_bridge_file_not_granted'
      )
    })
  })

  it('commits a download only at the CLI path and leaves an existing file untouched until then', async () => {
    await hostFixture(async ({ root, registry, attachmentId, next }) => {
      const path = join(root, 'saved.txt')
      await writeFile(path, 'original')
      const command = route(registry, 'browser.download', {
        page: 'p',
        path,
        selector: '#download'
      })
      void command.catch(() => undefined)
      const request = await next()
      expect(request.params).not.toHaveProperty('path')
      const transferId = String(request.params.downloadTransferId)
      const chunk = (offset: number, text: string, final: boolean) => ({
        attachmentId,
        transferId,
        offset,
        contentBase64: Buffer.from(text).toString('base64'),
        final
      })
      await expect(
        registry.writeDownload({ ...caller, pairedDeviceId: 'other' }, chunk(0, 'x', true))
      ).rejects.toThrow('desktop_browser_bridge_attachment_unknown')
      await registry.writeDownload(caller, chunk(0, 'hello ', false))
      expect(await readFile(path, 'utf8')).toBe('original')
      await expect(registry.writeDownload(caller, chunk(6, 'remote', true))).resolves.toEqual({
        hostFilename: 'saved.txt'
      })
      registry.settle(caller, { attachmentId, requestId: request.requestId, ok: true, result: {} })
      await expect(command).resolves.toEqual({ handled: true, result: { path } })
      expect(await readFile(path, 'utf8')).toBe('hello remote')
    })
  })

  it('refuses focus and transfer requests on a desktop that advertised neither capability', async () => {
    const registry = new DesktopBrowserBridgeRegistry()
    const emit = vi.fn()
    const attachment = registry.attach({ ...caller, emit })
    try {
      await expect(
        route(registry, 'browser.tabCreate', { activate: true, worktree: 'wt' })
      ).rejects.toMatchObject({ code: 'desktop_browser_bridge_not_forwarded' })
      await expect(
        route(registry, 'browser.download', {
          page: 'p',
          path: '/tmp/result.txt',
          selector: '#download'
        })
      ).rejects.toMatchObject({ code: 'desktop_browser_bridge_not_forwarded' })
      expect(emit).not.toHaveBeenCalled()
    } finally {
      attachment.detach()
    }
  })
})
