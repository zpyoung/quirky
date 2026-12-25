import type { ElectronApplication } from '@stablyai/playwright-test'
import { existsSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { paintHiddenWindow } from './helpers/hidden-window-paint'
import { buildLiveRunProvider } from './helpers/live-run-provider'
import { startMovedPageServer } from './helpers/moved-page-server'
import {
  closePreset,
  expectPreview,
  expectReady,
  expectResults,
  openButton,
  openPresets,
  presetsIn,
  previewPreset,
  resourceStep,
  results,
  savePreset,
  saveResource
} from './helpers/preset-panel'
import { FOLDER_NAME, openFolder, withPresetApp } from './helpers/preset-workspaces'
import { setHomeSeen } from './helpers/project-home-panel'
import {
  capturePanel,
  folder,
  press,
  project,
  resources,
  withRepository
} from './helpers/project-resources-profile'
import { presetRunCount } from './helpers/project-resources-store'
import { expect, test } from './helpers/quirky-app'
import {
  guide,
  notes,
  OPEN,
  PRESET,
  saveReleaseResources,
  script,
  tabsOf,
  WILL_OPEN
} from './helpers/release-preset'
import { expectOnlyAdded, readTabLayout } from './helpers/workspace-tab-layout'

const pipelines = 'quirky.pipelines'
const present = ['project-resources', 'pipelines'].every((name) =>
  existsSync(resolve('plugins', name, 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

let site: Awaited<ReturnType<typeof startMovedPageServer>>
test.beforeAll(async () => {
  site = await startMovedPageServer()
})
test.afterAll(() => site.stop())

test('opens the rest when something is missing or off, and each of those once it is back', async () => {
  test.setTimeout(360_000)
  await withRepository(async (base, repository) => {
    const options = {
      env: {
        QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
          [resources]: [project, folder],
          [pipelines]: [project, folder]
        })
      },
      plugins: [{ pluginKey: pipelines, root: await buildLiveRunProvider(base, true) }]
    }
    await withPresetApp(test.info(), { base, repository }, options, async (host) => {
      const { page, folderPath, userDataDir } = host
      const delivery = 'Desk delivery'
      const blocked = 'Release rehearsal'
      const workspace = FOLDER_NAME
      const original = join(folderPath, 'src/notes.ts')
      const elsewhere = join(userDataDir, 'notes-while-away.ts')
      const setProvider = (enabled: boolean) =>
        page.evaluate((change) => window.api.plugins.setEnabled(change), {
          pluginKey: pipelines,
          enabled
        })
      await openFolder(page)
      const saved = await saveReleaseResources(page, folder, site.guide)
      const address = {
        version: 1,
        hostId: 'local',
        projectKey: folder,
        provider: pipelines,
        type: 'run-delivery',
        keyspace: 1,
        key: 'run_desk',
        schema: 1
      }
      const live = await saveResource(page, folder, delivery, { kind: 'live', address })
      await savePreset(page, folder, blocked, [
        resourceStep(saved.script),
        resourceStep(saved.notes, true)
      ])
      await savePreset(page, folder, PRESET, [
        resourceStep(saved.notes),
        resourceStep(saved.script),
        resourceStep(live)
      ])
      await rename(original, elsewhere)
      await setProvider(false)
      const frame = await openPresets(page, folder)
      const before = await readTabLayout(page, folder)
      const gone = 'Missing. The source is gone.'

      await test.step('a required one keeps everything closed', async () => {
        await previewPreset(frame, blocked, folder)
        await expectPreview(frame, [
          [script, WILL_OPEN],
          [notes, gone]
        ])
        await expect(frame.locator('#preset-problem')).toHaveText(
          `${notes} is required and isn't available. Nothing was opened.`
        )
        await expect(openButton(frame)).toBeDisabled()
        await openButton(frame).dispatchEvent('click')
        await capturePanel(page, frame, 'preset-blocked')
        await expectOnlyAdded(page, folder, before, [])
        expect(presetRunCount(userDataDir)).toBe(0)
        await closePreset(frame)
      })

      await previewPreset(frame, PRESET, folder)
      const off = 'Skipped. Its plugin is off or has no access to this project.'
      const partly: [string, string][] = [
        [notes, gone],
        [script, WILL_OPEN],
        [delivery, off]
      ]
      await expectPreview(frame, partly)
      await openButton(frame).dispatchEvent('click')
      await expectReady(frame, { done: 1, total: 3, workspace })
      await expectResults(frame, [
        [notes, gone],
        [script, 'Opened'],
        [delivery, off]
      ])
      await expectOnlyAdded(page, folder, before, ['editor'])

      await rename(elsewhere, original)
      await press(presetsIn(frame), `Try again: ${notes}`)
      await expectReady(frame, { done: 2, total: 3, workspace })
      await expectOnlyAdded(page, folder, before, ['editor', 'editor'])

      await setProvider(true)
      const again = presetsIn(frame).getByRole('button', {
        name: `Try again: ${delivery}`,
        exact: true
      })
      // It reads nothing while it isn't seen, and this window stays hidden.
      await setHomeSeen(frame, 'visible')
      const shownRun = results(frame).nth(2)
      // The plugin takes a moment to answer after it was turned on.
      await expect(async () => {
        if (await again.isVisible()) {
          await again.dispatchEvent('click')
        }
        await expect(shownRun.locator('[data-status]').first()).toHaveText('Shown here', {
          timeout: 10_000
        })
      }).toPass({ timeout: 60_000 })
      await expectReady(frame, { done: 3, total: 3, workspace })
      await expect(async () => {
        await paintHiddenWindow(page)
        await expect(shownRun).toContainText('0 of 1 stages done', { timeout: 5_000 })
      }).toPass({ timeout: 60_000 })
      await expectResults(frame, [
        [notes, 'Opened'],
        [script, 'Opened'],
        [delivery, 'Shown here']
      ])
      await expectOnlyAdded(page, folder, before, ['editor', 'editor'])
      await closePreset(frame)

      await previewPreset(frame, PRESET, folder)
      await expectPreview(frame, [
        [notes, OPEN],
        [script, OPEN],
        [delivery, 'Will show here']
      ])
    })
  })
})

/** Ends the app without a chance to save when the window should open the preset's page. */
const endAtNextPage = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    for (const { webContents } of BrowserWindow.getAllWindows()) {
      const send = webContents.send.bind(webContents)
      webContents.send = (channel, ...args) => {
        if (channel === 'browser:requestTabCreate' && args[0]?.reuse?.create) {
          process.kill(process.pid, 'SIGKILL')
        }
        send(channel, ...args)
      }
    }
  })

test('goes on after a crash only when asked, and opens each entry once', async () => {
  test.setTimeout(420_000)
  await withRepository(async (base, repository) => {
    await withPresetApp(test.info(), { base, repository }, {}, async (host) => {
      const workspace = FOLDER_NAME
      await openFolder(host.page)
      const saved = await saveReleaseResources(host.page, folder, site.guide)
      await savePreset(host.page, folder, PRESET, [
        resourceStep(saved.guide),
        resourceStep(saved.notes),
        resourceStep(saved.script)
      ])
      // Everything so far is on disk before the crash.
      await host.relaunch()

      let frame = await openPresets(host.page, folder)
      await previewPreset(frame, PRESET, folder)
      await expectPreview(frame, [
        [guide, WILL_OPEN],
        [notes, WILL_OPEN],
        [script, WILL_OPEN]
      ])
      await endAtNextPage(host.app)
      await host.relaunch(async () => {
        // The window can be gone before the click is answered.
        await openButton(frame)
          .dispatchEvent('click')
          .catch(() => {})
      })

      const { page, userDataDir } = host
      const kindsNow = async () => ({
        pages: (await tabsOf(page, folder, 'browser')).length,
        files: (await tabsOf(page, folder, 'editor')).length
      })
      frame = await openPresets(page, folder)
      await expect(presetsIn(frame).locator('[data-unfinished]')).toContainText(
        `${PRESET} didn't finish opening in ${workspace}.`
      )
      expect(await kindsNow()).toEqual({ pages: 0, files: 0 })
      expect(presetRunCount(userDataDir)).toBe(1)

      await press(presetsIn(frame), `Continue opening ${PRESET} in ${workspace}`)
      await expectReady(frame, { done: 2, total: 3, workspace })
      await expectResults(frame, [
        [guide, "It isn't known if this opened. Try again opens it if it isn't open now."],
        [notes, 'Opened'],
        [script, 'Opened']
      ])
      expect(await kindsNow()).toEqual({ pages: 0, files: 2 })

      await press(presetsIn(frame), `Try again: ${guide}`)
      await expectReady(frame, { done: 3, total: 3, workspace })
      expect(await kindsNow()).toEqual({ pages: 1, files: 2 })
      await closePreset(frame)

      const allOpen = [guide, notes, script].map((name): [string, string] => [name, OPEN])
      await previewPreset(frame, PRESET, folder)
      await expectPreview(frame, allOpen)
      await openButton(frame).dispatchEvent('click')
      await expectReady(frame, { done: 3, total: 3, workspace })
      await expectResults(frame, allOpen)
      expect(await kindsNow()).toEqual({ pages: 1, files: 2 })
    })
  })
})
