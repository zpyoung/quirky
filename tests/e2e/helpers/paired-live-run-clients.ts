import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Locator, Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { readRunDelivery, runDeliveryTarget } from '../../../src/shared/plugins/live-run-view'
import {
  PairedResourceFollower,
  type PairedResourceState
} from '../../../src/shared/plugins/paired-resource-follower'
import type { PairedMobileClient } from './paired-mobile-client'
import { expect } from './quirky-app'
import { createSeededTestRepo } from './seeded-test-repo'

export const DEMO_PROJECT = 'project:repo:demo-project'
export const DEMO_RUN = 'run_demo'

/** Gives the profile one repository that the fixture provider has a run for. */
export async function seedDemoProject(directory: string): Promise<{ repo: string; id: string }> {
  const repo = createSeededTestRepo({ publishPath: false })
  const file = join(directory, 'quirky-data.json')
  const profile = z.looseObject({}).parse(JSON.parse(await readFile(file, 'utf8')))
  profile.repos = [
    {
      id: 'demo-project',
      path: repo,
      displayName: 'Demo',
      badgeColor: 'blue',
      addedAt: Date.now()
    }
  ]
  await writeFile(file, JSON.stringify(profile))
  return { repo, id: `demo-project::${repo}` }
}

/** Test windows stay hidden, so the page is told whether someone looks at it. */
export const setSeen = (page: Page, state: DocumentVisibilityState) =>
  page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)

/** Opens the runs of the workspace on screen. */
export async function openPipelineRuns(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'New tab', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Pipeline runs', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

export async function openDemoRun(page: Page): Promise<Locator> {
  const dialog = await openPipelineRuns(page)
  const run = dialog.getByRole('button', { name: new RegExp(`Delivery of ${DEMO_RUN}`) })
  await expect(run).toBeVisible({ timeout: 30_000 })
  await run.focus()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('button', { name: 'All runs' })).toBeFocused()
  return dialog
}

/** The app's own follower and reader, over a phone's credentials and connection. */
export function followDemoRun(phone: PairedMobileClient, workspace: string) {
  let state: PairedResourceState | null = null
  const follower = new PairedResourceFollower(
    {
      capabilities: async () =>
        z.object({ capabilities: z.array(z.string()) }).parse(await phone.call('status.get'))
          .capabilities,
      subscribe: async (request, { onEvent, onError, onClose }) => {
        const stream = await phone.subscribe('plugins.liveResources.subscribe', request, {
          onResponse: (response) =>
            response.ok ? onEvent(response.result) : onError(response.error),
          onError,
          onClose
        })
        return { unsubscribe: () => stream.close() }
      },
      acknowledge: (params) => phone.call('plugins.liveResources.acknowledge', params),
      release: (params) => phone.call('plugins.liveResources.release', params)
    },
    runDeliveryTarget(workspace, DEMO_RUN),
    (next) => (state = next)
  )
  const view = () => (state && 'view' in state ? state.view : null)
  return {
    follower,
    state: () => state,
    run: () => {
      const held = view()
      return held && readRunDelivery(held)
    },
    /** Everything the phone holds, as text. */
    held: () => JSON.stringify([...(view()?.records ?? [])])
  }
}
