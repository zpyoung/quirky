import type { FrameLocator, Page } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { paintHiddenWindow } from './helpers/hidden-window-paint'
import { buildLiveRunProvider } from './helpers/live-run-provider'
import {
  approve,
  capturePanel,
  folder,
  press,
  project,
  resources,
  resourcesSession,
  runResources,
  seedProfile,
  settled,
  withRepository
} from './helpers/project-resources-profile'
import { expect, test } from './helpers/quirky-app'
import { adjustRun, releaseWithout } from './helpers/run-history-panels'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const pipelines = 'quirky.pipelines'
const present = ['project-resources', 'pipelines'].every((name) =>
  existsSync(resolve('plugins', name, 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

const savedReply = z.object({
  ok: z.literal(true),
  value: z.object({ entry: z.object({ id: z.string(), revision: z.number() }) })
})

/** Pins one run by its address, which is all that is saved of it. */
async function pinRun(page: Page, projectKey: string, label: string, key: string) {
  const address = {
    version: 1,
    hostId: 'local',
    projectKey,
    provider: pipelines,
    type: 'run-delivery',
    keyspace: 1,
    key,
    schema: 1
  }
  const change = () => ({ projectKey, operationId: randomUUID() })
  const target = { kind: 'live', address }
  const { entry } = savedReply.parse(
    await runResources(page, 'resources.save', { ...change(), target, label })
  ).value
  const { id, revision: expectedRevision } = entry
  expect(
    await runResources(page, 'resources.pin', { ...change(), id, expectedRevision, pinned: true })
  ).toMatchObject({ ok: true })
}

/** Test windows stay hidden, so the panel is told whether someone looks at it. */
const setSeen = (frame: FrameLocator, seen: DocumentVisibilityState) =>
  frame.locator('html').evaluate((_html, state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    document.dispatchEvent(new Event('visibilitychange'))
  }, seen)

async function openHome(page: Page, name: string): Promise<FrameLocator> {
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
  await setSeen(frame, 'visible')
  return frame
}

const livePart = (frame: FrameLocator) => frame.locator('[data-pin] .live')

/** What is on screen is only known once a hidden window has painted. */
async function expectPhase(page: Page, frame: FrameLocator, phase: string) {
  await expect(async () => {
    await paintHiddenWindow(page)
    await expect(livePart(frame)).toHaveAttribute('data-live', phase, { timeout: 5_000 })
  }).toPass({ timeout: 60_000 })
}

test('keeps a pinned run current, reads it once with updates off and survives its plugin', async () => {
  test.setTimeout(300_000)
  await withRepository(async (base, repository) => {
    const session = resourcesSession(test.info(), {
      QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
        [resources]: [project, folder],
        [pipelines]: [project, folder]
      })
    })
    let running: Awaited<ReturnType<typeof session.launch>> | undefined
    try {
      const provider = await buildLiveRunProvider(base, true)
      await seedProfile(session.userDataDir, base, repository, [provider])
      running = await session.launch()
      const { page } = running
      await waitForSessionReady(page)
      await waitForActiveWorktree(page)
      await approve(page, [resources, pipelines])
      await pinRun(page, project, 'App delivery', 'run_release')
      await pinRun(page, folder, 'Desk delivery', 'run_desk')

      let frame = await openHome(page, 'Release app')
      await press(frame, 'Edit handoff note')
      await frame.getByLabel('Next step').fill('Watch the cutover')
      await frame.locator('[data-control="save-note"]').dispatchEvent('click')
      await expect(frame.locator('#handoff')).toContainText('Watch the cutover')

      await expectPhase(page, frame, 'live')
      await expect(livePart(frame)).toContainText('Running')
      await expect(livePart(frame)).toContainText('0 of 1 stages done')
      await expect(livePart(frame)).toContainText('Costs: not shared here')
      await capturePanel(page, frame, 'project-home-live-running')

      await adjustRun(page, project, { finished: true })
      await expect(livePart(frame)).toContainText('1 of 1 stages done', { timeout: 30_000 })
      await expect(livePart(frame)).not.toContainText('Running')

      await setSeen(frame, 'hidden')
      await adjustRun(page, project, { finished: false })
      await setSeen(frame, 'visible')
      await expect(livePart(frame)).toContainText('Running', { timeout: 30_000 })

      await press(frame, 'Keep pins updated')
      await expectPhase(page, frame, 'once')
      await expect(livePart(frame)).toContainText('Updates are off.')
      await adjustRun(page, project, { finished: true })
      await press(frame, 'Refresh App delivery')
      await expect(livePart(frame)).toContainText('1 of 1 stages done', { timeout: 30_000 })
      await capturePanel(page, frame, 'project-home-live-updates-off')

      frame = await openHome(page, 'Release desk')
      await expect(frame.locator('[data-pin]')).toHaveCount(1)
      await expectPhase(page, frame, 'live')
      await expect(livePart(frame)).toContainText('Running')
      await expect(frame.locator('#home')).not.toContainText('App delivery')

      await releaseWithout(page, provider, 'run-delivery')
      await approve(page, [pipelines])
      frame = await openHome(page, 'Release app')
      await expect(
        frame.getByRole('button', { name: 'Keep pins updated', exact: true })
      ).toHaveAttribute('aria-pressed', 'false')
      await expectPhase(page, frame, 'unavailable')
      await expect(livePart(frame)).not.toContainText(/Running|Finished|stages done/)
      await expect(frame.locator('[data-pin]')).toContainText('App delivery')
      await expect(frame.locator('#handoff')).toContainText('Watch the cutover')
      await capturePanel(page, frame, 'project-home-live-withheld')
    } finally {
      await session.dispose(running?.app)
    }
  })
})
