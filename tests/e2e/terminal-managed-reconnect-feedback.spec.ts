import { writeFile } from 'node:fs/promises'
import type { Locator } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from './helpers/paired-electron-client'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { waitForActivePanePtyId } from './helpers/terminal'
import { REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS } from '../../src/renderer/src/components/terminal-pane/remote-runtime-pty-recovery-limits'
import type { PublicKnownRuntimeEnvironment } from '../../src/shared/runtime-environments'
import {
  RUNTIME_HOST_STATUS_CHANNEL,
  type RuntimeHostStatusSnapshot
} from '../../src/shared/runtime-host-status'

type ViewerProbe = { attempts: number; connects: string[]; visible: boolean; focused: boolean }

async function pressHiddenButton(locator: Locator): Promise<void> {
  await locator.evaluate((button) => {
    if (!(button instanceof HTMLButtonElement)) {
      throw new Error('Expected the real pane button')
    }
    button.click()
  })
}

test('distinguishes retry, stopped recovery and managed owner decisions in the hidden terminal', async ({
  quirkyPage
}, testInfo) => {
  test.setTimeout(180_000)
  await waitForSessionReady(quirkyPage)
  const worktreeId = await waitForActiveWorktree(quirkyPage)
  await ensureTerminalVisible(quirkyPage)
  await waitForActivePanePtyId(quirkyPage)
  const offer = await createRuntimeDesktopPairingOffer(quirkyPage)
  const client = await launchPairedElectronClient(offer, testInfo, 'Fixture SSH server')
  const { app, page, environmentId } = client
  try {
    await app.evaluate(
      ({ ipcMain, BrowserWindow }, { environmentId, statusChannel, url }) => {
        if (!('_invokeHandlers' in ipcMain) || !(ipcMain._invokeHandlers instanceof Map)) {
          throw new Error('Missing Electron invoke registry')
        }
        const viewer = BrowserWindow.getAllWindows().find(
          (window) => window.webContents.getURL() === url
        )
        const originalSubscribe = ipcMain._invokeHandlers.get('runtimeEnvironments:subscribe')
        const originalConnect = ipcMain._invokeHandlers.get('runtimeEnvironments:connect')
        const originalList = ipcMain._invokeHandlers.get('runtimeEnvironments:list')
        if (
          !viewer ||
          typeof originalSubscribe !== 'function' ||
          typeof originalConnect !== 'function' ||
          typeof originalList !== 'function'
        ) {
          throw new Error('Missing paired viewer transport')
        }
        let subscriptionId: string | undefined
        let dropped = false
        let attempts = 0
        const connects: string[] = []
        ipcMain.removeHandler('runtimeEnvironments:list')
        ipcMain.handle('runtimeEnvironments:list', async (event) => {
          const catalog: PublicKnownRuntimeEnvironment[] = await originalList(event)
          if (event.sender !== viewer.webContents) {
            return catalog
          }
          return catalog.map((owner) =>
            owner.id === environmentId
              ? {
                  ...owner,
                  quirkydDeployment: {
                    sshTargetId: 'fixture-ssh',
                    sshTargetGeneration: 1,
                    localPort: 1,
                    remotePort: 1
                  }
                }
              : owner
          )
        })
        ipcMain.removeHandler('runtimeEnvironments:subscribe')
        ipcMain.handle(
          'runtimeEnvironments:subscribe',
          (
            event,
            args: {
              selector: string
              method: string
              subscriptionId?: string
            }
          ) => {
            if (
              event.sender === viewer.webContents &&
              args.selector === environmentId &&
              args.method === 'terminal.multiplex'
            ) {
              attempts++
              if (dropped) {
                throw new Error('Remote Quirky runtime closed the connection.')
              }
              subscriptionId = args.subscriptionId
            }
            return originalSubscribe(event, args)
          }
        )
        ipcMain.removeHandler('runtimeEnvironments:connect')
        ipcMain.handle('runtimeEnvironments:connect', (event, args: { selector: string }) => {
          if (event.sender !== viewer.webContents) {
            return originalConnect(event, args)
          }
          connects.push(args.selector)
          return {
            ok: false,
            id: 'fixture-connect',
            error: { code: 'unauthorized', message: 'Fixture pairing refused' }
          }
        })
        ipcMain.on('qrk269:drop', () => {
          if (!subscriptionId || dropped) {
            throw new Error('Expected a live fixture terminal subscription')
          }
          dropped = true
          viewer.webContents.send('runtimeEnvironments:subscriptionEvent', {
            subscriptionId,
            type: 'close'
          })
        })
        ipcMain.on('qrk269:publish', (_event, snapshot: RuntimeHostStatusSnapshot) => {
          viewer.webContents.send(statusChannel, snapshot)
        })
        ipcMain.on('qrk269:read', (_event, reply: (state: ViewerProbe) => void) => {
          reply({ attempts, connects, visible: viewer.isVisible(), focused: viewer.isFocused() })
        })
      },
      { environmentId, statusChannel: RUNTIME_HOST_STATUS_CHANNEL, url: page.url() }
    )
    await expect
      .poll(() =>
        page.evaluate(
          (id) =>
            window.__store
              ?.getState()
              .allWorktrees()
              .some((worktree) => worktree.id === id),
          worktreeId
        )
      )
      .toBe(true)
    const pairingRevision = await page.evaluate(
      async ({ worktreeId, environmentId }) => {
        const catalog = await window.api.runtimeEnvironments.list()
        const state = window.__store?.getState()
        const owner = catalog.find((entry) => entry.id === environmentId)
        if (!state || !owner?.quirkydDeployment) {
          throw new Error('Missing inert fixture deployment descriptor')
        }
        state.setRuntimeEnvironments(catalog)
        state.setActiveWorktree(worktreeId, `runtime:${environmentId}`)
        return owner.pairingRevision ?? owner.createdAt
      },
      { worktreeId, environmentId }
    )
    await ensureTerminalVisible(page, 30_000)
    expect(await waitForActivePanePtyId(page, 30_000)).toContain(`remote:${environmentId}@@`)

    const pane = page
      .locator(`.pane[data-pty-id^="remote:${environmentId}@@"]`)
      .filter({ visible: true })
      .first()
    await expect(pane).toHaveAttribute('data-pty-recovery-state', 'connected')
    // Dismiss the unrelated first-run hint before pausing the renderer clock.
    const board = page.getByRole('button', { name: 'Workspace board', exact: true })
    await pressHiddenButton(board)
    await expect(board).toHaveAttribute('aria-pressed', 'true')
    await pressHiddenButton(board)
    await expect(board).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByText('Workspace board moved to the bottom bar')).toHaveCount(0)
    await expect(pane).toHaveAttribute('data-pty-recovery-state', 'connected')
    const banner = pane.locator('[data-terminal-remote-runtime-reconnect-banner]')
    const info = () =>
      app.evaluate(({ ipcMain }) => {
        const probe: { result?: ViewerProbe } = {}
        ipcMain.emit('qrk269:read', undefined, (value: ViewerProbe) => {
          probe.result = value
        })
        if (!probe.result) {
          throw new Error('Missing viewer transport receipt')
        }
        return probe.result
      })
    const cdp = await page.context().newCDPSession(page)
    const capture = async (file: string) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      await writeFile(
        testInfo.outputPath(`managed-reconnect-${file}.png`),
        Buffer.from(data, 'base64')
      )
    }
    try {
      await page.clock.pauseAt(new Date())
      await app.evaluate(({ ipcMain }) => ipcMain.emit('qrk269:drop'))
      await expect
        .poll(() => pane.getAttribute('data-pty-recovery-state'))
        .toMatch(/^(recovering|backoff)$/)
      await page.clock.runFor(4_999)
      expect(await banner.count()).toBe(0)
      await page.clock.runFor(1)
      await expect(banner).toContainText('Quirky is retrying automatically.')
      await expect(banner).toContainText('Down for 5 sec')
      expect(await banner.getByRole('button').count()).toBe(0)
      await capture('retry')
      await page.clock.fastForward(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS)
      await expect(banner).toContainText('Automatic retries stopped')
      await expect(banner.getByRole('button', { name: 'Reconnect' })).toBeEnabled()
      await capture('stopped')

      const beforeAction = await info()
      expect(beforeAction.connects).toEqual([])
      const publish = (
        blockedReason: 'access-revoked' | 'server-replaced',
        sequence: number,
        revision = pairingRevision
      ) =>
        app.evaluate(
          ({ ipcMain }, snapshot) => ipcMain.emit('qrk269:publish', undefined, snapshot),
          {
            environmentId,
            pairingRevision: revision,
            sequence,
            checkedAt: Date.now(),
            status: null,
            verification: 'blocked',
            transport: 'disconnected',
            blockedReason
          } satisfies RuntimeHostStatusSnapshot
        )
      // A stale revision must not consume the owner sequence or replace the active pane's action.
      await publish('server-replaced', 100_002, pairingRevision - 1)
      for (const [blockedReason, sequence] of [
        ['access-revoked', 100_000],
        ['server-replaced', 100_001]
      ] as const) {
        await publish(blockedReason, sequence)
        const action = blockedReason === 'access-revoked' ? 'Reconnect' : 'Open server settings'
        await expect(banner.getByRole('button', { name: action })).toBeEnabled()
        await expect(banner).toHaveAttribute(
          'data-terminal-remote-runtime-reconnect-banner',
          blockedReason === 'access-revoked' ? 'pairing-refused' : 'server-replaced'
        )
        await capture(blockedReason)
        if (blockedReason === 'access-revoked') {
          await pressHiddenButton(banner.getByRole('button', { name: action }))
          await expect.poll(async () => (await info()).connects).toEqual([environmentId])
          await page.clock.runFor(1_000)
          expect((await info()).attempts).toBe(beforeAction.attempts)
        }
      }
      expect(await info()).toMatchObject({
        connects: [environmentId],
        visible: false,
        focused: false
      })
      expect(await client.getDirectSshAttemptTargetIds()).toEqual([])
    } finally {
      await cdp.detach()
    }
  } finally {
    await client.dispose()
  }
})
