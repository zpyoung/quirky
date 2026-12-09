import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type {
  BrowserClientHostCommandEvent,
  BrowserClientHostCommandResult
} from '../../shared/browser-client-host-protocol'
import {
  BROWSER_CLIENT_AGENT_DOWNLOAD_HOST_CAPABILITY,
  BROWSER_CLIENT_FILE_CHANNEL_HOST_CAPABILITY
} from '../../shared/browser-client-file-channel-protocol'
import { browserClientPathDownloads } from './browser-client-agent-file-transfers'
import { BrowserHostLeaseRegistry } from './browser-host/browser-host-lease-registry'
import { routeRuntimeBrowserClientAutomation } from './runtime-browser-client-automation'
import { RuntimeBrowserPageRegistry } from './runtime-browser-page-registry'

describe('runtime browser client automation routing', () => {
  it('routes an explicit client page and returns its exact command result', async () => {
    const fixture = await createFixture()
    const routing = routeRuntimeBrowserClientAutomation({
      method: 'browser.click',
      params: { page: 'page-a', x: 10, y: 20 },
      pages: fixture.pages,
      leases: fixture.leases,
      resolveWorkspace: fixture.resolveWorkspace
    })

    const command = await fixture.waitForCommand()
    expect(command).toMatchObject({
      browserPageId: 'page-a',
      command: {
        type: 'automation',
        method: 'browser.click',
        params: { page: 'page-a', x: 10, y: 20 }
      }
    })
    fixture.settle({ status: 'completed', value: { clicked: true } })
    await expect(routing).resolves.toEqual({ handled: true, result: { clicked: true } })
    expect(fixture.resolveWorkspace).not.toHaveBeenCalled()
  })

  it('routes the active client page in an explicit folder or worktree workspace', async () => {
    const fixture = await createFixture()
    const routing = routeRuntimeBrowserClientAutomation({
      method: 'browser.snapshot',
      params: { worktree: 'id:folder:folder-a' },
      pages: fixture.pages,
      leases: fixture.leases,
      resolveWorkspace: fixture.resolveWorkspace
    })

    await fixture.waitForCommand()
    fixture.settle({ status: 'completed', value: { url: 'https://example.test/' } })
    await expect(routing).resolves.toEqual({
      handled: true,
      result: { url: 'https://example.test/' }
    })
    expect(fixture.resolveWorkspace).toHaveBeenCalledWith('id:folder:folder-a')
  })

  it('keeps server pages and non-targeted browser methods on the server', async () => {
    const fixture = await createFixture()

    await expect(
      routeRuntimeBrowserClientAutomation({
        method: 'browser.click',
        params: { page: 'server-page', x: 10 },
        pages: fixture.pages,
        leases: fixture.leases,
        resolveWorkspace: fixture.resolveWorkspace
      })
    ).resolves.toEqual({ handled: false })
    await expect(
      routeRuntimeBrowserClientAutomation({
        method: 'browser.tabList',
        params: { page: 'page-a' },
        pages: fixture.pages,
        leases: fixture.leases,
        resolveWorkspace: fixture.resolveWorkspace
      })
    ).resolves.toEqual({ handled: false })
    expect(fixture.command).toBeUndefined()
  })

  it.each([
    ['browser.cookie.get', {}, 'browser_client_cookies_unsupported'],
    ['browser.cookie.set', {}, 'browser_client_cookies_unsupported'],
    ['browser.cookie.delete', {}, 'browser_client_cookies_unsupported'],
    ['browser.clipboardRead', {}, 'browser_client_clipboard_unsupported'],
    ['browser.clipboardWrite', {}, 'browser_client_clipboard_unsupported'],
    ['browser.keypress', { key: 'v+Meta' }, 'browser_client_clipboard_unsupported']
  ])('keeps %s away from the paired desktop', async (method, params, code) => {
    const fixture = await createFixture({ automation: false })
    await expect(
      routeRuntimeBrowserClientAutomation({
        method,
        params: { ...params, page: 'page-a' },
        pages: fixture.pages,
        leases: fixture.leases,
        resolveWorkspace: fixture.resolveWorkspace
      })
    ).rejects.toMatchObject({ code })
  })

  it('surfaces missing host capability and exact client execution failures', async () => {
    const legacy = await createFixture({ automation: false })
    await expect(
      routeRuntimeBrowserClientAutomation({
        method: 'browser.click',
        params: { page: 'page-a', x: 10 },
        pages: legacy.pages,
        leases: legacy.leases,
        resolveWorkspace: legacy.resolveWorkspace
      })
    ).rejects.toThrow('browser_host_capability_unavailable')

    const failed = await createFixture()
    const routing = routeRuntimeBrowserClientAutomation({
      method: 'browser.click',
      params: { page: 'page-a', x: 10 },
      pages: failed.pages,
      leases: failed.leases,
      resolveWorkspace: failed.resolveWorkspace
    })
    await failed.waitForCommand()
    failed.settle({ status: 'failed', errorCode: 'browser_client_page_automation_failed' })
    await expect(routing).rejects.toThrow('browser_client_page_automation_failed')
  })

  it('refuses --expect-url for a client that would drop it, without sending the command', async () => {
    const older = await createFixture()
    await expect(
      routeRuntimeBrowserClientAutomation({
        method: 'browser.click',
        params: { page: 'page-a', element: '@e1', expectUrl: 'https://example.test/a' },
        pages: older.pages,
        leases: older.leases,
        resolveWorkspace: older.resolveWorkspace
      })
    ).rejects.toMatchObject({ code: 'browser_expect_url_unsupported' })
  })

  it('brings back the client’s URL mismatch with its diagnostics', async () => {
    const mismatch = {
      expectedUrl: 'https://example.test/a',
      actualUrl: 'https://example.test/b',
      browserPageId: 'page-a',
      mayHaveStarted: false
    }
    const fixture = await createFixture({ expectUrl: true })
    const routing = routeRuntimeBrowserClientAutomation({
      method: 'browser.click',
      params: { page: 'page-a', element: '@e1', expectUrl: mismatch.expectedUrl },
      pages: fixture.pages,
      leases: fixture.leases,
      resolveWorkspace: fixture.resolveWorkspace
    })
    await fixture.waitForCommand()
    fixture.settle({
      status: 'failed',
      errorCode: 'browser_expected_url_mismatch',
      expectedUrlMismatch: mismatch
    })
    await expect(routing).rejects.toMatchObject({
      code: 'browser_expected_url_mismatch',
      data: mismatch
    })
  })

  it('downloads to the server without sending the destination path to the paired desktop', async () => {
    const root = await mkdtemp(join(tmpdir(), 'quirky-paired-download-'))
    try {
      const fixture = await createFixture({ download: true })
      const path = join(root, 'out', 'report.txt')
      const routing = routeRuntimeBrowserClientAutomation({
        method: 'browser.download',
        params: { page: 'page-a', selector: '#download', path },
        pages: fixture.pages,
        leases: fixture.leases,
        caller: { kind: 'local-cli' },
        resolveWorkspace: fixture.resolveWorkspace
      })
      void routing.catch(() => undefined)
      const event = await fixture.waitForCommand()
      if (event.command.type !== 'automation') {
        throw new Error('Expected a download command')
      }
      expect(event.command.params).not.toHaveProperty('path')
      const transferId = String(event.command.params.downloadTransferId)
      const receiver = browserClientPathDownloads(fixture.pages)
      fixture.settle({ status: 'completed', value: { downloadStarted: true } })
      await expect(
        receiver.write(
          'page-a',
          {
            transferId,
            offset: 0,
            contentBase64: Buffer.from('report').toString('base64'),
            final: true
          },
          event.pageHostGeneration
        )
      ).resolves.toEqual({ hostFilename: 'report.txt' })
      await expect(routing).resolves.toEqual({ handled: true, result: { path } })
      expect(await readFile(path, 'utf8')).toBe('report')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

async function createFixture(
  options: { automation?: boolean; expectUrl?: boolean; download?: boolean } = {}
) {
  const leases = new BrowserHostLeaseRegistry({
    authorityRuntimeId: 'runtime-a',
    authorityEpoch: 'epoch-a'
  })
  const lease = leases.attach({
    browserHostClientId: 'host-a',
    connectionId: 'connection-a',
    pairedDeviceId: 'device-a',
    hostCapabilities:
      options.automation === false
        ? ['webview']
        : [
            'webview',
            'automation-v1',
            ...(options.expectUrl ? ['expect-url-v1'] : []),
            ...(options.download
              ? [
                  BROWSER_CLIENT_FILE_CHANNEL_HOST_CAPABILITY,
                  BROWSER_CLIENT_AGENT_DOWNLOAD_HOST_CAPABILITY
                ]
              : [])
          ],
    pageCommandProtocolVersion: 1,
    ...(options.download ? { fileChannelProtocolVersion: 1 as const } : {}),
    pageInventoryProtocolVersion: 1,
    pageInventory: [],
    pageReconciliationProtocolVersion: 1
  }).lease
  let command: BrowserClientHostCommandEvent | undefined
  let commandWaiter: ((event: BrowserClientHostCommandEvent) => void) | undefined
  leases.attachCommandDelivery(
    {
      authorityEpoch: lease.authorityEpoch,
      browserHostClientId: lease.browserHostClientId,
      browserHostGeneration: lease.browserHostGeneration,
      pairedDeviceId: lease.pairedDeviceId
    },
    (event) => {
      command = event
      commandWaiter?.(event)
      commandWaiter = undefined
    }
  )
  const creation = leases.createClientPage({
    browserPageId: 'page-a',
    browserHostClientId: 'host-a',
    pairedDeviceId: 'device-a',
    browserProfileId: 'default',
    executionHostKey: 'native:runtime-a:7'
  })
  if (!command) {
    throw new Error('expected browser client create command')
  }
  settleCommand(command, { status: 'completed' })
  const placement = await creation
  command = undefined
  const pages = new RuntimeBrowserPageRegistry()
  pages.publishClientPage({
    browserPageId: 'page-a',
    workspaceId: 'workspace-a',
    browserProfileId: 'default',
    executionHostKey: 'native:runtime-a:7',
    placement,
    url: 'https://example.test/',
    loading: false,
    active: true
  })
  const resolveWorkspace = vi.fn(async () => ({ id: 'workspace-a' }))
  function settleCommand(
    event: BrowserClientHostCommandEvent,
    result: BrowserClientHostCommandResult
  ) {
    leases.settleClientPageCommand(
      {
        authorityEpoch: lease.authorityEpoch,
        browserHostClientId: lease.browserHostClientId,
        browserHostGeneration: lease.browserHostGeneration,
        pairedDeviceId: lease.pairedDeviceId,
        connectionId: lease.connectionId
      },
      {
        authorityRuntimeId: event.authorityRuntimeId,
        authorityEpoch: event.authorityEpoch,
        browserHostClientId: event.browserHostClientId,
        browserHostGeneration: event.browserHostGeneration,
        pageCommandProtocolVersion: event.pageCommandProtocolVersion,
        ...(event.pageReconciliationProtocolVersion
          ? { pageReconciliationProtocolVersion: event.pageReconciliationProtocolVersion }
          : {}),
        browserPageId: event.browserPageId,
        pageHostGeneration: event.pageHostGeneration,
        commandSequence: event.commandSequence,
        commandId: event.commandId,
        result
      }
    )
  }
  return {
    leases,
    pages,
    resolveWorkspace,
    get command() {
      return command
    },
    waitForCommand() {
      if (command) {
        return Promise.resolve(command)
      }
      return new Promise<BrowserClientHostCommandEvent>((resolve) => {
        commandWaiter = resolve
      })
    },
    settle(result: BrowserClientHostCommandResult) {
      if (!command) {
        throw new Error('expected browser client command')
      }
      settleCommand(command, result)
    }
  }
}
