import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

const HOST_PROBE = 'host.platform'

for (const viewport of [
  { label: 'normal', width: 1280, height: 900 },
  { label: 'narrow', width: 560, height: 720 }
]) {
  test(`Send and scoped Revoke stay usable with a pairing toast at ${viewport.label} width`, async ({
    electronApp,
    quirkyPage: page,
    claudeStub
  }, testInfo) => {
    test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await page.evaluate(
      (command) =>
        window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } }),
      buildFakeAgentCommandOverride(claudeStub.command)
    )
    const sessionId = await createChatOnHost(page, worktreeId)
    const readTabId = () =>
      page.evaluate(
        ({ worktreeId, sessionId }) =>
          window.__store
            ?.getState()
            .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
        { worktreeId, sessionId }
      )
    await expect.poll(readTabId).toBeTruthy()
    await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`).click()
    const chat = chatView(page)
    const composer = chatComposer(chat)
    const send = chatSendButton(chat)
    const replies = chat.getByText('Stub reply.', { exact: true })
    const notice = page.locator('[data-sonner-toast]').filter({
      has: page.getByText('Phone paired', { exact: true })
    })
    const tabToToastButton = async (name: string) => {
      const button = notice.getByRole('button', { name, exact: true })
      await page.keyboard.press('Alt+t')
      for (let i = 0; i < 4; i += 1) {
        if (await button.evaluate((element) => element === document.activeElement)) {
          break
        }
        await page.keyboard.press('Tab')
      }
      await expect(button).toBeFocused()
    }
    const pairedIds = () =>
      page.evaluate(async () =>
        (await window.api.mobile.listDevices()).devices.map((d) => d.deviceId)
      )
    const capture = (name: string) =>
      page.screenshot({
        path: testInfo.outputPath(
          'appearance-screenshots',
          `pairing-toast-${viewport.label}-${name}.png`
        ),
        animations: 'disabled'
      })
    const hostWindow = await electronApp.browserWindow(page)
    expect(await hostWindow.evaluate((win) => win.isVisible())).toBe(false)

    const control = pairMobileClient(await createDesktopMobilePairingOffer(page))
    try {
      const hostPlatform = await control.call(HOST_PROBE)
      await expect(notice).toBeVisible()
      const controlIds = await pairedIds()
      expect(controlIds).toHaveLength(1)
      // The hosted title-bar controls cover the toast close button's pointer target.
      await tabToToastButton('Close toast')
      await page.keyboard.press('Enter')
      await expect(notice).toHaveCount(0)

      await composer.click()
      await page.keyboard.type('Pointer fixture draft')
      await expect(send).toBeEnabled()
      const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
      try {
        await expect(phone.call(HOST_PROBE)).resolves.toEqual(hostPlatform)
        await expect(notice).toBeInViewport({ ratio: 1 })
        await expect(composer).toBeFocused()
        const beforeRevoke = await pairedIds()
        expect(beforeRevoke).toHaveLength(2)
        expect(beforeRevoke).toEqual(expect.arrayContaining(controlIds))

        await expect(send).toBeInViewport({ ratio: 1 })
        await capture('pointer-send')
        await send.click()
        await expect(replies).toHaveCount(1, { timeout: 30_000 })
        await expect(notice).toBeVisible()
        await expect(chatStopButton(chat)).toHaveCount(0)

        await composer.click()
        await page.keyboard.type('Keyboard fixture draft')
        await expect(send).toBeEnabled()
        await page.keyboard.press('Enter')
        await expect(replies).toHaveCount(2, { timeout: 30_000 })
        await expect(notice).toBeVisible()

        const revoke = notice.getByRole('button', { name: 'Revoke', exact: true })
        await expect(revoke).toBeInViewport({ ratio: 1 })
        await revoke.click({ trial: true })
        await tabToToastButton('Revoke')
        await capture('keyboard-revoke')
        await page.keyboard.press('Enter')
        await expect.poll(pairedIds).toEqual(controlIds)
        await expect(phone.request(HOST_PROBE)).rejects.toMatchObject({ code: 'unauthorized' })
        await expect(control.call(HOST_PROBE)).resolves.toEqual(hostPlatform)
        expect(await hostWindow.evaluate((win) => win.isVisible())).toBe(false)
      } finally {
        phone.dispose()
      }
    } finally {
      control.dispose()
    }
  })
}
