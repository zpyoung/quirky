import { once } from 'node:events'
import { createServer } from 'node:http'
import type {} from '../../src/preload/api-types'
import type { BrowserDialogReceipt } from '../../src/shared/browser-javascript-dialog'
import type { BrowserScreencastResult } from '../../src/shared/runtime-browser-contracts'
import type { PairingCreateOfferResult } from '../../src/shared/pairing-create-offer-contract'
import { PAIRING_CREATE_OFFER_METHOD } from '../../src/shared/pairing-create-offer-contract'
import {
  launchElectronMainOnly,
  type ElectronMainTestDriver,
  type ElectronTestDriver
} from './helpers/electron-without-focus-emulation'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
import { focusMaterializedRemoteBrowserPane } from './helpers/materialized-remote-browser-pane'
import {
  launchPairedElectronClientWithoutFocusEmulation,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'
import type {} from './helpers/runtime-types'

type Viewer = Pick<PairedElectronClient<ElectronTestDriver>, 'page' | 'environmentId'>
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
  origin: string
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
  const fixture = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><title>Offscreen modal witness</title>
      <script>
        window.runDialog = (kind, message) => {
          window.dialogOutcome = 'pending'
          setTimeout(() => {
            const result = window[kind](message)
            window.dialogOutcome = result === undefined ? 'undefined' : result
          }, 0)
        }
      </script>`)
  })
  let host: HeadlessPairedRuntimeHost<ElectronMainTestDriver> | undefined
  let owner: PairedElectronClient<ElectronTestDriver> | undefined
  let other: PairedElectronClient<ElectronTestDriver> | undefined
  try {
    const listening = once(fixture, 'listening')
    fixture.listen(0, '127.0.0.1')
    await listening
    const address = fixture.address()
    if (!address || typeof address === 'string') {
      throw new Error('The fixture requires an isolated loopback listener')
    }
    const origin = `http://127.0.0.1:${address.port}`
    const server = await launchHeadlessPairedRuntimeHost({ launch: launchElectronMainOnly })
    host = server
    await server.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    owner = await launchPairedElectronClientWithoutFocusEmulation(
      server.offer,
      testInfo,
      'Dialog owner',
      {}
    )
    const { result: secondOffer } = await server.client.call<PairingCreateOfferResult>(
      PAIRING_CREATE_OFFER_METHOD,
      {
        scope: 'runtime',
        address: '127.0.0.1',
        rotate: true
      }
    )
    if (!secondOffer.available) {
      throw new Error(`The fixture could not pair its second viewer: ${secondOffer.reason}`)
    }
    other = await launchPairedElectronClientWithoutFocusEmulation(
      { pairingUrl: secondOffer.pairingUrl },
      testInfo,
      'Other viewer',
      {}
    )
    const worktree = `path:${testRepoPath}`
    const url = `${origin}/raw-dialogs`
    const {
      result: { browserPageId }
    } = await server.client.call<{ browserPageId: string }>('browser.tabCreate', { worktree, url })
    const target = { worktree, page: browserPageId }
    const readGuest = () =>
      server.app.evaluate(({ BrowserWindow, webContents }, url) => {
        const guest = webContents.getAllWebContents().find((contents) => contents.getURL() === url)
        return guest && !guest.isLoading()
          ? {
              id: guest.id,
              visible: BrowserWindow.fromWebContents(guest)?.isVisible()
            }
          : null
      }, url)
    await expect.poll(readGuest).toMatchObject({ visible: false })
    const guest = await readGuest()
    if (!guest) {
      throw new Error('No offscreen guest for the native fixture URL')
    }
    const execute = (expression: string) =>
      server.app.evaluate(
        ({ webContents }, { id, expression }) => {
          const page = webContents.fromId(id)
          if (!page) {
            throw new Error('The exact offscreen guest is gone')
          }
          return page.executeJavaScript(expression)
        },
        { id: guest.id, expression }
      )
    const open = (kind: 'alert' | 'confirm', message: string) =>
      execute(`window.runDialog(${JSON.stringify(kind)}, ${JSON.stringify(message)})`)
    const outcome = () => execute('window.dialogOutcome')

    const legacy = await startProbe(other, target, 'legacy', false)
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
    expect(await reply(other, alert)).toMatchObject(rejected)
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

    await open('confirm', 'Retire on unpair')
    const unpaired = await expectOpened(replacement, 'confirm', 'Retire on unpair', origin)
    const removed = await owner.page.evaluate(
      (selector) => window.api.runtimeEnvironments.remove({ selector }),
      owner.environmentId
    )
    expect(removed.removed.id).toBe(owner.environmentId)
    await expect.poll(outcome).toBe(false)

    const remaining = await startProbe(other, target, 'remaining', true)
    await open('confirm', 'Retire on tab close')
    const closed = await expectOpened(remaining, 'confirm', 'Retire on tab close', origin)
    expect(
      await reply(other, { ...unpaired, subscriptionId: remaining.subscriptionId })
    ).toMatchObject(rejected)
    await server.client.call('browser.tabClose', target)
    await expect.poll(readGuest).toBeNull()
    expect(await reply(other, closed)).toMatchObject(rejected)
    await remaining.stop()

    const uiUrl = `${origin}/viewer-dialog`
    const { result: uiTab } = await server.client.call<{ browserPageId: string }>(
      'browser.tabCreate',
      {
        worktree,
        url: uiUrl,
        activate: true
      }
    )
    const viewerPage = other.page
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
    await focusMaterializedRemoteBrowserPane(other.page, {
      environmentId: other.environmentId,
      remotePageId: uiTab.browserPageId,
      worktreeId
    })
    await expect(other.page.getByTestId('remote-browser-frame').first()).toBeVisible({
      timeout: 30_000
    })
    const uiGuest = (expression: string) =>
      server.app.evaluate(
        ({ webContents }, { url, expression }) => {
          const contents = webContents
            .getAllWebContents()
            .find((candidate) => candidate.getURL() === url)
          if (!contents) {
            throw new Error('No offscreen guest for the desktop witness')
          }
          return contents.executeJavaScript(expression)
        },
        { url: uiUrl, expression }
      )
    const message = 'Cancel the real native confirmation'
    await uiGuest(`window.runDialog('confirm', ${JSON.stringify(message)})`)
    const dialog = other.page.getByRole('dialog').filter({ hasText: message })
    await expect(dialog).toBeVisible()
    await other.page.screenshot({ path: testInfo.outputPath('offscreen-browser-dialog.png') })
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => uiGuest('window.dialogOutcome')).toBe(false)
  } finally {
    try {
      await Promise.all([other?.dispose(), owner?.dispose(), host?.dispose()])
    } finally {
      if (fixture.listening) {
        const closed = once(fixture, 'close')
        fixture.closeAllConnections()
        fixture.close()
        await closed
      }
    }
  }
})
