// Opens a project's home from the sidebar and reads the pins that it keeps current.
import type { FrameLocator, Page } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { paintHiddenWindow } from './hidden-window-paint'
import { runResources, settled } from './project-resources-profile'
import { expect } from './quirky-app'

/** Pins something that is already saved. */
export async function pinSaved(
  page: Page,
  projectKey: string,
  { id, revision: expectedRevision }: { id: string; revision: number }
) {
  const change = { projectKey, operationId: randomUUID() }
  expect(
    await runResources(page, 'resources.pin', { ...change, id, expectedRevision, pinned: true })
  ).toMatchObject({ ok: true })
}

/** Test windows stay hidden, so the panel is told whether someone looks at it. */
export const setHomeSeen = (frame: FrameLocator, seen: DocumentVisibilityState) =>
  frame.locator('html').evaluate((_html, state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    document.dispatchEvent(new Event('visibilitychange'))
  }, seen)

/** The sidebar ignores a press while it reads its rows again, so an early one is repeated. */
export async function openLiveHome(page: Page, name: string): Promise<FrameLocator> {
  const frame = page.frameLocator('iframe[title="Project Resources"]:visible')
  const home = page
    .getByRole('region', { name: 'Plugin resources', exact: true })
    .getByRole('button', { name, exact: true })
  await expect(async () => {
    await home.click({ timeout: 5_000 })
    await expect(frame.locator('#scope option:checked')).toHaveText(name, { timeout: 5_000 })
  }).toPass({ timeout: 60_000 })
  await settled(frame)
  await expect(frame.locator('#home')).toBeVisible()
  await setHomeSeen(frame, 'visible')
  return frame
}

export const livePart = (frame: FrameLocator) => frame.locator('[data-pin] .live')

/** What is on screen is only known once a hidden window has painted. */
export async function expectPhase(page: Page, frame: FrameLocator, phase: string) {
  await expect(async () => {
    await paintHiddenWindow(page)
    await expect(livePart(frame)).toHaveAttribute('data-live', phase, { timeout: 5_000 })
  }).toPass({ timeout: 60_000 })
}
