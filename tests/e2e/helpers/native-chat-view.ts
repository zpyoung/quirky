import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Locator, Page, TestInfo } from '@stablyai/playwright-test'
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

export type ChatStamp = { text: string; dateTime: string }

/** The pause stamps the transcript draws, in order: their text and the host time they name. */
export async function chatStamps(chat: Locator) {
  return chat.locator('[data-chat-row="stamp"] time').evaluateAll((times) =>
    times.map((time) => ({
      text: time.textContent ?? '',
      dateTime: time.getAttribute('datetime') ?? ''
    }))
  )
}

/** The strip tab of the chat a session id names, once the host has given it one. */
export async function chatTab(page: Page, worktreeId: string, sessionId: string) {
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
export async function sendChatPrompt(page: Page, chat: Locator, text: string) {
  await chatComposer(chat).click()
  await page.keyboard.type(text)
  await chatSendButton(chat).click()
}

const ISOLATED_HOST_CLOCK_KEY = '__quirkyE2eIsolatedHostClock'

/**
 * Pins `Date.now` in this test's Electron main process alone, so host stamps read the set
 * time until `restore` puts the process clock back. Nothing outside the launched app —
 * no operating-system clock, renderer, stub or test process — sees the change.
 */
export function isolatedHostClock(electronApp: ElectronApplication) {
  return {
    async set(atMs: number) {
      await electronApp.evaluate(
        (_electron, { key, atMs: target }: { key: string; atMs: number }) => {
          // SAFETY: the clock state is this test's own, held on the main process globalThis under its key.
          const holder = globalThis as unknown as Record<
            string,
            { originalNow: () => number; virtualNow: number } | undefined
          >
          const existing = holder[key]
          if (existing) {
            existing.virtualNow = target
            return
          }
          const state = { originalNow: Date.now, virtualNow: target }
          holder[key] = state
          Date.now = () => state.virtualNow
        },
        { key: ISOLATED_HOST_CLOCK_KEY, atMs }
      )
    },
    async restore() {
      await electronApp.evaluate((_electron, key: string) => {
        // SAFETY: the clock state is this test's own, held on the main process globalThis under its key.
        const holder = globalThis as unknown as Record<
          string,
          { originalNow: () => number; virtualNow: number } | undefined
        >
        const state = holder[key]
        if (state) {
          Date.now = state.originalNow
          delete holder[key]
        }
      }, ISOLATED_HOST_CLOCK_KEY)
    }
  }
}

/**
 * Attaches a screenshot of the renderer taken over CDP, which paints a hidden window without
 * showing or focusing it.
 */
export async function captureRendererScreenshot(
  page: Page,
  testInfo: TestInfo,
  folder: string,
  name: string
) {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath(folder, `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

/** Attaches a chat screenshot over CDP, which paints a hidden window without showing or focusing it. */
export async function captureChatScreenshot(page: Page, testInfo: TestInfo, name: string) {
  await captureRendererScreenshot(page, testInfo, 'native-chat-screenshots', name)
}
