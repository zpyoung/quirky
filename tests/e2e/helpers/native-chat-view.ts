import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import { expect } from './quirky-app'

/** The structured chat view of the active chat tab. */
export function chatView(page: Page): Locator {
  return page.locator('[data-native-chat-root="true"]')
}

/** The chat's CodeMirror composer, which exposes its content element as a textbox. */
export function chatComposer(chat: Locator): Locator {
  return chat.getByRole('textbox')
}

export function chatSendButton(chat: Locator): Locator {
  return chat.getByRole('button', { name: 'Send', exact: true })
}

export function chatStopButton(chat: Locator): Locator {
  return chat.getByRole('button', { name: 'Stop', exact: true })
}

/** The strip tab of the chat a session id names, once the host has given it one. */
export async function chatTab(page: Page, worktreeId: string, sessionId: string): Promise<Locator> {
  const readTabId = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  await expect.poll(readTabId, { timeout: 30_000 }).toBeTruthy()
  return page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`)
}

/** Types a prompt into the chat's composer and sends it. */
export async function sendChatPrompt(page: Page, chat: Locator, text: string): Promise<void> {
  await chatComposer(chat).click()
  await page.keyboard.type(text)
  await chatSendButton(chat).click()
}

/**
 * Attaches a screenshot of the renderer taken over CDP, which paints a hidden window without
 * showing or focusing it.
 */
export async function captureChatScreenshot(
  page: Page,
  testInfo: TestInfo,
  name: string
): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath('native-chat-screenshots', `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}
