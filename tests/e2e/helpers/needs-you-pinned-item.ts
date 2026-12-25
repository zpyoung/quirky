import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { expect } from './quirky-app'
import type { NeedsYouItem } from '../../../src/shared/needs-you/needs-you-types'

declare global {
  // eslint-disable-next-line no-var -- renderer-side unsubscribe for this spec's pinned item
  var __e2eNeedsYouPin: (() => void) | undefined
}

/** Keeps the host-built item in this app's own Needs you list, even when its stream rewrites the list. */
export async function pinNeedsYouItem(page: Page, item: NeedsYouItem): Promise<void> {
  await page.evaluate((item) => {
    const store = window.__store
    if (!store) {
      throw new Error('The test store is not exposed')
    }
    const pin = (): void => {
      const local = store.getState().needsYouHosts.local
      if (!local || local.mode !== 'ledger') {
        return
      }
      if (local.items.some((existing) => existing.id === item.id)) {
        return
      }
      store.getState().setNeedsYouHost({ ...local, items: [...local.items, item] })
    }
    pin()
    window.__e2eNeedsYouPin = store.subscribe(pin)
  }, item)
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const local = window.__store?.getState().needsYouHosts.local
        return local?.mode === 'ledger' && local.items.some((existing) => existing.id === id)
      }, item.id)
    )
    .toBe(true)
}

export async function unpinNeedsYouItem(page: Page): Promise<void> {
  await page.evaluate(() => {
    const stop = window.__e2eNeedsYouPin
    window.__e2eNeedsYouPin = undefined
    stop?.()
  })
}

export async function captureScreenshot(page: Page, file: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}
