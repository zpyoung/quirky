import type { Page } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import type { BrowserEvalResult } from '../../src/shared/runtime-browser-contracts'
import { launchElectronMainOnly } from './helpers/electron-without-focus-emulation'
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
import {
  focusMaterializedRemoteBrowserPane,
  waitForMaterializedRemoteBrowserPane
} from './helpers/materialized-remote-browser-pane'
import {
  assertOnlyLoopbackListeners,
  launchPairedBrowserDialogViewer,
  type PairedBrowserDialogViewer
} from './helpers/paired-browser-dialog-viewer'
import { expect, test } from './helpers/quirky-app'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import type {} from './helpers/runtime-types'

// What this proves: a paired client whose remote browser stream drops retries on a bounded budget,
// then surfaces a Reconnect control instead of either giving up silently or retrying forever. The
// failure is real, not injected — the runtime connection is dropped, so every restart genuinely
// fails while it is down.

async function callEnvironment<TResult>(
  page: Page,
  environmentId: string,
  method: string,
  params: unknown
): Promise<TResult> {
  return page.evaluate(
    async ({ environmentId, method, params }) => {
      const response = await window.api.runtimeEnvironments.call({
        selector: environmentId,
        method,
        params
      })
      if (!response.ok) {
        throw new Error(`${response.error.code}: ${response.error.message}`)
      }
      return response.result
    },
    { environmentId, method, params }
  ) as Promise<TResult>
}

test('bounds remote browser stream retries, then offers reconnect', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(300_000)
  const host: HeadlessPairedRuntimeHost = await launchHeadlessPairedRuntimeHost()
  let client: PairedElectronClient | null = null

  try {
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    client = await launchPairedElectronClient(host.offer, testInfo, 'Remote browser reconnect')
    const page = client.page

    await expect
      .poll(() => page.evaluate(() => window.__store?.getState().allWorktrees().length ?? 0), {
        timeout: 60_000,
        message: 'paired client never saw a host worktree'
      })
      .toBeGreaterThan(0)
    const worktreeId = await page.evaluate(
      () => window.__store?.getState().allWorktrees()[0]?.id ?? null
    )
    if (!worktreeId) {
      throw new Error('paired client did not receive the host worktree')
    }

    const created = await callEnvironment<{ browserPageId: string }>(
      page,
      client.environmentId,
      'browser.tabCreate',
      { worktree: `id:${worktreeId}`, url: 'about:blank', activate: true }
    )
    // The client mirrors the host's browser tabs on its own, so this opens the pane a user would
    // click into. It used to build a second local pane for the same runtime page, which is not a
    // state a user can reach: two panes on one connection means two screencast subscribers, and the
    // runtime keeps only the newest — the loser sits on a dead stream with a frozen frame.
    await focusMaterializedRemoteBrowserPane(page, {
      environmentId: client.environmentId,
      remotePageId: created.browserPageId,
      worktreeId
    })

    // The stream is live once the pane paints a remote frame.
    const remoteFrame = page.getByTestId('remote-browser-frame').first()
    await expect(remoteFrame).toBeVisible({ timeout: 60_000 })

    const errorToast = page.getByTestId('remote-browser-stream-error')
    // exact: true, because accessible-name matching is a case-insensitive SUBSTRING match by
    // default. The pane toolbar's egress indicator is labelled 'Browsing on <host>', and this
    // test's host is named 'Remote browser reconnect' — so the loose locator matched the
    // indicator and reported a reconnect control on a perfectly healthy stream.
    const reconnectButton = page.getByRole('button', { name: 'Reconnect', exact: true })
    await expect(reconnectButton).toHaveCount(0)

    // Leave a pane-owned notice on screen before the drop. It outranks the stream's own message by
    // design (it is the only response to what the user typed), so if nothing clears it on a status
    // change, the stranded pane below reports a stale URL complaint next to its Reconnect button and
    // never says what actually happened. The 'Lost connection' assertion after the drop is what
    // catches that.
    // Scoped to the pane holding the remote frame: a workspace can hold more than one browser pane.
    const remotePane = page
      .getByTestId('remote-browser-pane')
      .filter({ has: page.getByTestId('remote-browser-frame') })
    const addressBar = remotePane.locator('[data-quirky-browser-address-bar="true"]')
    await addressBar.click()
    await addressBar.fill('about:config')
    await addressBar.press('Enter')
    await expect(errorToast).toContainText('Enter a valid http(s) or localhost URL.')

    // Drop the runtime connection: the stream closes and every restart attempt now genuinely fails.
    await page.evaluate(async (selector) => {
      await window.api.runtimeEnvironments.disconnect({ selector })
    }, client.environmentId)

    // Mid-budget: the pane is retrying, so it must NOT be offering reconnect yet.
    await expect(errorToast).toBeVisible({ timeout: 60_000 })
    // The pane must speak for itself here, not echo the transport's log string.
    await expect(errorToast).toContainText('Lost connection to the remote server.')
    await expect(errorToast).not.toContainText('Runtime environment')
    await expect(reconnectButton).toHaveCount(0)

    // Budget spans 500ms+1s+2s+4s+8s; once spent the control appears and retrying stops.
    await expect(reconnectButton).toBeVisible({ timeout: 90_000 })
    await page.screenshot({
      path: testInfo.outputPath('remote-browser-reconnect.png'),
      fullPage: false
    })
    await testInfo.attach('reconnect-ui', {
      path: testInfo.outputPath('remote-browser-reconnect.png'),
      contentType: 'image/png'
    })

    // It must stay put rather than quietly resuming a retry loop.
    await page.waitForTimeout(15_000)
    await expect(reconnectButton).toBeVisible()

    // Clicking the frozen frame is the natural reaction to a stuck pane, and the input handlers
    // clear the error optimistically — so without a guard this exact gesture deletes the user's only
    // way back, then repaints the raw transport string once the queued RPC fails.
    await remoteFrame.click({ position: { x: 40, y: 40 }, force: true })
    await page.waitForTimeout(1_000)
    await expect(reconnectButton).toBeVisible()
    await expect(errorToast).not.toContainText('Runtime environment')

    await expect
      .poll(
        () =>
          page.evaluate(async (selector) => {
            const response = await window.api.runtimeEnvironments.connect({ selector })
            return response.ok
          }, client!.environmentId),
        { timeout: 60_000, message: 'paired client never reconnected to the host runtime' }
      )
      .toBe(true)

    // Why the frame src and not just visibility: the pane deliberately keeps the last frame painted
    // during a restart, so "an image is showing" is also true of a frozen, dead stream. A changed
    // object URL means a NEW frame actually arrived, which only a live subscription can produce.
    const frozenFrameSrc = await remoteFrame.getAttribute('src')
    await reconnectButton.click()
    await expect(errorToast).toHaveCount(0, { timeout: 60_000 })
    await expect(remoteFrame).toBeVisible({ timeout: 60_000 })
    await expect
      .poll(() => remoteFrame.getAttribute('src'), {
        timeout: 60_000,
        message: 'remote stream never delivered a new frame after reconnect'
      })
      .not.toBe(frozenFrameSrc)
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})

// The other door into the same failure: the pane never had a stream to lose. A drop-only fix leaves
// this one stranded on a bare error, which is the original bug wearing a different hat.
test('offers reconnect when the remote browser never opens at all', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(300_000)
  const host: HeadlessPairedRuntimeHost = await launchHeadlessPairedRuntimeHost()
  let client: PairedElectronClient | null = null

  try {
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    client = await launchPairedElectronClient(host.offer, testInfo, 'Remote browser cold failure')
    const page = client.page

    await expect
      .poll(() => page.evaluate(() => window.__store?.getState().allWorktrees().length ?? 0), {
        timeout: 60_000,
        message: 'paired client never saw a host worktree'
      })
      .toBeGreaterThan(0)
    const worktreeId = await page.evaluate(
      () => window.__store?.getState().allWorktrees()[0]?.id ?? null
    )
    if (!worktreeId) {
      throw new Error('paired client did not receive the host worktree')
    }

    const created = await callEnvironment<{ browserPageId: string }>(
      page,
      client.environmentId,
      'browser.tabCreate',
      { worktree: `id:${worktreeId}`, url: 'about:blank', activate: true }
    )

    // Let the mirrored tab arrive while the link is still up, but leave it unfocused: focusing is
    // what mounts the pane, and this test needs the very first open to happen after the drop.
    const target = {
      environmentId: client.environmentId,
      remotePageId: created.browserPageId,
      worktreeId
    }
    await waitForMaterializedRemoteBrowserPane(page, target)

    // Drop the connection BEFORE the pane mounts, so the very first open fails and no stream ever
    // exists. Nothing here can be recovered by restarting a subscription.
    await page.evaluate(async (selector) => {
      await window.api.runtimeEnvironments.disconnect({ selector })
    }, client.environmentId)
    await focusMaterializedRemoteBrowserPane(page, target)

    const errorToast = page.getByTestId('remote-browser-stream-error')
    // exact: true — see the first test: 'Reconnect' is a substring of the egress indicator's label.
    const reconnectButton = page.getByRole('button', { name: 'Reconnect', exact: true })
    await expect(errorToast).toBeVisible({ timeout: 90_000 })
    await expect(errorToast).toContainText('Cannot reach the remote server.')
    await expect(errorToast).not.toContainText('Runtime environment')
    await expect(reconnectButton).toBeVisible({ timeout: 90_000 })
    await page.screenshot({
      path: testInfo.outputPath('remote-browser-cold-failure.png'),
      fullPage: false
    })
    await testInfo.attach('reconnect-ui-cold-failure', {
      path: testInfo.outputPath('remote-browser-cold-failure.png'),
      contentType: 'image/png'
    })

    await expect
      .poll(
        () =>
          page.evaluate(async (selector) => {
            const response = await window.api.runtimeEnvironments.connect({ selector })
            return response.ok
          }, client!.environmentId),
        { timeout: 60_000, message: 'paired client never reconnected to the host runtime' }
      )
      .toBe(true)

    // Reconnect must build the stream from nothing, not resume something that never existed.
    await reconnectButton.click()
    await expect(errorToast).toHaveCount(0, { timeout: 60_000 })
    await expect(page.getByTestId('remote-browser-frame').first()).toBeVisible({
      timeout: 60_000
    })
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})

test('answers a JavaScript prompt from a headless browser stream', async ({ testRepoPath }) => {
  test.setTimeout(180_000)
  const host = await launchHeadlessPairedRuntimeHost({
    launch: launchElectronMainOnly,
    loopbackOnly: true
  })
  let client: PairedBrowserDialogViewer | null = null
  try {
    assertOnlyLoopbackListeners(host.app.process().pid)
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    client = await launchPairedBrowserDialogViewer(host.offer)
    const { page, environmentId } = client
    const getWorktreeId = () =>
      page.evaluate(() => window.__store?.getState().allWorktrees()[0]?.id ?? null)
    await expect.poll(getWorktreeId, { timeout: 60_000 }).not.toBeNull()
    const worktreeId = await getWorktreeId()
    if (!worktreeId) {
      throw new Error('Expected a paired workspace')
    }
    const { browserPageId } = await callEnvironment<{ browserPageId: string }>(
      page,
      environmentId,
      'browser.tabCreate',
      { worktree: `id:${worktreeId}`, url: 'about:blank', activate: true }
    )
    await focusMaterializedRemoteBrowserPane(page, {
      environmentId,
      remotePageId: browserPageId,
      worktreeId
    })
    await expect(page.getByTestId('remote-browser-frame').first()).toBeVisible({ timeout: 60_000 })

    const evaluate = (expression: string) =>
      callEnvironment<BrowserEvalResult>(page, environmentId, 'browser.eval', {
        worktree: `id:${worktreeId}`,
        page: browserPageId,
        expression
      })
    const message = 'Pick a color for this browser session'
    const dialog = page.getByRole('dialog').filter({ hasText: message })
    await evaluate(`(() => {
      window.promptOutcome = 'scheduled'
      setTimeout(() => {
        window.promptOutcome = 'entered'
        try {
          window.promptAnswer = prompt(${JSON.stringify(message)})
          window.promptOutcome = JSON.stringify({ returned: window.promptAnswer })
        } catch (error) {
          window.promptOutcome = String(error)
        }
      }, 0)
    })()`)
    try {
      await expect(dialog).toBeVisible({ timeout: 30_000 })
    } catch (error) {
      const outcome = await evaluate('window.promptOutcome').then(
        (reply) => reply.result,
        (failure: unknown) => String(failure)
      )
      throw new Error(
        `Headless prompt did not reach the stream viewer; guest outcome: ${outcome}`,
        {
          cause: error
        }
      )
    }
    await dialog.getByRole('textbox', { name: 'Answer' }).fill('Blue')
    await dialog.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(async () => (await evaluate('window.promptAnswer')).result).toBe('Blue')

    const cancelMessage = 'Cancel this browser prompt'
    const cancelDialog = page.getByRole('dialog').filter({ hasText: cancelMessage })
    await evaluate(
      `setTimeout(() => { window.promptAnswer = prompt(${JSON.stringify(cancelMessage)}) }, 0)`
    )
    await expect(cancelDialog).toBeVisible()
    await cancelDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(cancelDialog).toHaveCount(0)
    await expect
      .poll(async () => (await evaluate('window.promptAnswer === null')).result)
      .toBe('true')
  } finally {
    await client?.dispose()
    await host.dispose()
  }
})
