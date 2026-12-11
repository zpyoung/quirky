import type {} from '../../src/preload/api-types'
import type { BrowserDialogReceipt } from '../../src/shared/browser-javascript-dialog'
import type { BrowserScreencastResult } from '../../src/shared/runtime-browser-contracts'
import {
  launchElectronMainOnly,
  type ElectronMainTestDriver
} from './helpers/electron-without-focus-emulation'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
import { focusMaterializedRemoteBrowserPane } from './helpers/materialized-remote-browser-pane'
import {
  assertOnlyLoopbackListeners,
  launchPairedBrowserDialogViewer,
  type PairedBrowserDialogViewer
} from './helpers/paired-browser-dialog-viewer'
import { expect, test } from './helpers/quirky-app'
import type {} from './helpers/runtime-types'

type Viewer = Pick<PairedBrowserDialogViewer, 'page' | 'environmentId'>
type Probe = { events: BrowserScreencastResult[]; unsubscribe: () => void }
type ProbeWindow = Window & { dialogProbes?: Record<string, Probe> }
type BrowserTarget = { worktree: string; page: string }

async function startProbe(viewer: Viewer, target: BrowserTarget, key: string, scoped: boolean) {
  const { page, environmentId } = viewer
  await page.evaluate(
    async ({ environmentId, target, key, scoped }) => {
      const state = window as ProbeWindow
      const probes = (state.dialogProbes ??= {})
      const events: BrowserScreencastResult[] = []
      const subscription = await window.api.runtimeEnvironments.subscribe(
        {
          selector: environmentId,
          method: 'browser.screencast',
          params: { ...target, format: 'jpeg', ...(scoped ? { scopedDialogs: 1 } : {}) }
        },
        {
          onResponse: (response) => {
            if (response.ok) {
              // SAFETY: this fixed RPC subscription returns BrowserScreencastResult.
              events.push(response.result as BrowserScreencastResult)
            }
          },
          onBinary: () => {}
        }
      )
      probes[key] = { events, unsubscribe: subscription.unsubscribe }
    },
    { environmentId, target, key, scoped }
  )
  const events = () =>
    page.evaluate((key) => (window as ProbeWindow).dialogProbes?.[key]?.events ?? [], key)
  await expect
    .poll(async () => (await events()).find((event) => event.type === 'ready'), {
      timeout: 25_000
    })
    .toMatchObject({ browserPageId: target.page, dialogProtocol: 'offscreen-v1' })
  const ready = (await events()).find((event) => event.type === 'ready')
  if (!ready) {
    throw new Error('The offscreen stream never became ready')
  }
  return {
    events,
    subscriptionId: ready.subscriptionId,
    stop: () =>
      page.evaluate((key) => (window as ProbeWindow).dialogProbes?.[key]?.unsubscribe(), key)
  }
}

async function reply(viewer: Viewer, receipt: BrowserDialogReceipt) {
  return viewer.page.evaluate(
    async ({ environmentId, receipt }) => {
      return window.api.runtimeEnvironments.call({
        selector: environmentId,
        method: 'browser.pagePromptAnswer',
        params: { ...receipt, answer: { accept: true, promptText: '' } }
      })
    },
    { environmentId: viewer.environmentId, receipt }
  )
}

async function expectOpened(
  probe: { events: () => Promise<BrowserScreencastResult[]>; subscriptionId: string },
  dialogType: 'alert' | 'confirm',
  message: string,
  origin: string | null
): Promise<BrowserDialogReceipt> {
  const opened = async () =>
    (await probe.events()).find((event) => event.type === 'dialog' && event.message === message)
  await expect
    .poll(opened)
    .toMatchObject({ dialogType, origin, receipt: { subscriptionId: probe.subscriptionId } })
  const event = await opened()
  if (event?.type !== 'dialog' || !event.receipt?.requestId) {
    throw new Error('The native dialog did not carry an exact request receipt')
  }
  return event.receipt
}

const accepted = { ok: true, result: { result: 'answered' } }
const rejected = { ok: true, result: { result: 'rejected' } }

test('offscreen Electron dialogs authorize one exact viewer receipt and retire it with its owner', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(180_000)
  let host: HeadlessPairedRuntimeHost<ElectronMainTestDriver> | undefined
  let owner: PairedBrowserDialogViewer | undefined
  try {
    const server = await launchHeadlessPairedRuntimeHost({
      launch: launchElectronMainOnly,
      loopbackOnly: true
    })
    host = server
    assertOnlyLoopbackListeners(server.app.process().pid)
    await server.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    owner = await launchPairedBrowserDialogViewer(server.offer)
    const worktree = `path:${testRepoPath}`
    const url = 'about:blank'
    const origin = null
    const {
      result: { browserPageId }
    } = await server.client.call<{ browserPageId: string }>('browser.tabCreate', {
      worktree,
      url,
      activate: false,
      placement: { kind: 'server' }
    })
    const target = { worktree, page: browserPageId }
    const readGuests = () =>
      server.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => ({
          id: window.webContents.id,
          visible: window.isVisible(),
          url: window.webContents.getURL()
        }))
      )
    const getGuestId = async (): Promise<number> => {
      await expect.poll(readGuests).toEqual([{ id: expect.any(Number), url, visible: false }])
      const [guest] = await readGuests()
      return guest.id
    }
    const execute = (id: number, expression: string) =>
      server.app.evaluate(
        ({ webContents }, { id, expression }) => {
          const page = webContents.fromId(id)
          if (!page) {
            throw new Error('The exact offscreen guest is gone')
          }
          return page.executeJavaScript(expression)
        },
        { id, expression }
      )
    const openGuestDialog = (id: number, kind: 'alert' | 'confirm', message: string) =>
      execute(
        id,
        `(() => {
        window.dialogOutcome = 'pending'
        setTimeout(() => {
          const result = ${kind}(${JSON.stringify(message)})
          window.dialogOutcome = result === undefined ? 'undefined' : result
        }, 0)
      })()`
      )
    const guestId = await getGuestId()
    const open = (kind: 'alert' | 'confirm', message: string) =>
      openGuestDialog(guestId, kind, message)
    const outcome = () => execute(guestId, 'window.dialogOutcome')

    const legacy = await startProbe(owner, target, 'legacy', false)
    await open('confirm', 'No opted-in viewer')
    await expect.poll(outcome).toBe(false)
    expect((await legacy.events()).filter((event) => event.type === 'dialog')).toEqual([])

    const first = await startProbe(owner, target, 'first', true)
    await open('alert', 'First native alert')
    const alert = await expectOpened(first, 'alert', 'First native alert', origin)
    const legacyReply = await owner.page.evaluate(
      ({ selector, target }) =>
        window.api.runtimeEnvironments.call({
          selector,
          method: 'browser.dialogAccept',
          params: target
        }),
      { selector: owner.environmentId, target }
    )
    expect(legacyReply).toMatchObject({ ok: false, error: { code: 'browser_no_dialog' } })
    expect(
      (
        await server.client.call('browser.pagePromptAnswer', {
          ...alert,
          answer: { accept: true, promptText: '' }
        })
      ).result
    ).toMatchObject(rejected.result)
    expect(await reply(owner, { ...alert, subscriptionId: legacy.subscriptionId })).toMatchObject(
      rejected
    )
    expect(await reply(owner, alert)).toMatchObject(accepted)
    await expect.poll(first.events).toContainEqual({ type: 'dialogClosed', receipt: alert })
    await expect.poll(outcome).toBe('undefined')
    expect(await reply(owner, alert)).toMatchObject(rejected)

    await open('confirm', 'Confirm after alert')
    const confirmation = await expectOpened(first, 'confirm', 'Confirm after alert', origin)
    expect(await reply(owner, alert)).toMatchObject(rejected)
    expect(await reply(owner, confirmation)).toMatchObject(accepted)
    await expect.poll(outcome).toBe(true)

    await open('confirm', 'Bounded native confirm')
    const expired = await expectOpened(first, 'confirm', 'Bounded native confirm', origin)
    await expect
      .poll(first.events, { timeout: 22_000 })
      .toContainEqual({ type: 'dialogClosed', receipt: expired })
    await expect.poll(outcome).toBe(false)
    expect(await reply(owner, expired)).toMatchObject(rejected)

    await open('confirm', 'Retire on viewer replacement')
    const replaced = await expectOpened(first, 'confirm', 'Retire on viewer replacement', origin)
    const replacement = await startProbe(owner, target, 'replacement', true)
    expect(replacement.subscriptionId).not.toBe(first.subscriptionId)
    await expect.poll(outcome).toBe(false)
    expect(await reply(owner, replaced)).toMatchObject(rejected)
    expect((await replacement.events()).filter((event) => event.type === 'dialog')).toEqual([])

    await open('confirm', 'Retire on tab close')
    const closed = await expectOpened(replacement, 'confirm', 'Retire on tab close', origin)
    await server.client.call('browser.tabClose', target)
    await expect.poll(readGuests).toEqual([])
    expect(await reply(owner, closed)).toMatchObject(rejected)
    await replacement.stop()

    const { result: uiTab } = await server.client.call<{ browserPageId: string }>(
      'browser.tabCreate',
      {
        worktree,
        url,
        activate: true,
        placement: { kind: 'server' }
      }
    )
    const viewerPage = owner.page
    const readWorktreeId = () =>
      viewerPage.evaluate(
        (path) =>
          window.__store
            ?.getState()
            .allWorktrees()
            .find((item) => item.path === path)?.id,
        testRepoPath
      )
    await expect.poll(readWorktreeId).toBeTruthy()
    const worktreeId = await readWorktreeId()
    if (!worktreeId) {
      throw new Error('The paired desktop did not receive the fixture workspace')
    }
    await focusMaterializedRemoteBrowserPane(viewerPage, {
      environmentId: owner.environmentId,
      remotePageId: uiTab.browserPageId,
      worktreeId
    })
    await expect(viewerPage.getByTestId('remote-browser-frame').first()).toBeVisible({
      timeout: 30_000
    })
    const uiGuest = await getGuestId()
    const message = 'Cancel the real native confirmation'
    await openGuestDialog(uiGuest, 'confirm', message)
    const dialog = viewerPage.getByRole('dialog').filter({ hasText: message })
    await expect(dialog).toBeVisible()
    await viewerPage.screenshot({ path: testInfo.outputPath('offscreen-browser-dialog.png') })
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => execute(uiGuest, 'window.dialogOutcome')).toBe(false)
    await server.client.call('browser.tabClose', { worktree, page: uiTab.browserPageId })
    await expect.poll(readGuests).toEqual([])

    const { result: unpairTab } = await server.client.call<{ browserPageId: string }>(
      'browser.tabCreate',
      { worktree, url, activate: false, placement: { kind: 'server' } }
    )
    const unpairTarget = { worktree, page: unpairTab.browserPageId }
    const unpairProbe = await startProbe(owner, unpairTarget, 'unpair', true)
    const unpairGuest = await getGuestId()
    await openGuestDialog(unpairGuest, 'confirm', 'Retire on unpair')
    await expectOpened(unpairProbe, 'confirm', 'Retire on unpair', origin)
    const removed = await viewerPage.evaluate(
      (selector) => window.api.runtimeEnvironments.remove({ selector }),
      owner.environmentId
    )
    expect(removed.removed.id).toBe(owner.environmentId)
    await expect
      .poll(() => execute(unpairGuest, 'window.dialogOutcome'), { timeout: 10_000 })
      .toBe(false)
  } finally {
    await Promise.all([owner?.dispose(), host?.dispose()])
  }
})
