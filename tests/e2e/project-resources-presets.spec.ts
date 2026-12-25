import type { FrameLocator, Page } from '@stablyai/playwright-test'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { startMovedPageServer } from './helpers/moved-page-server'
import {
  agentStep,
  closePreset,
  closeResources,
  expectPreview,
  expectReady,
  expectResults,
  letAgentsUse,
  link,
  openButton,
  openPresets,
  placeName,
  presetsIn,
  previewPreset,
  resourceStep,
  results,
  savePreset,
  saveResource,
  startTerminal,
  terminalStep
} from './helpers/preset-panel'
import {
  addShells,
  commitSetup,
  connectedTo,
  createUnopenedWorktree,
  endShells,
  expectShells,
  FILES,
  FOLDER_NAME,
  linesIn,
  openCreatedWorktree,
  openFolder,
  watchProcesses,
  withPresetApp,
  type PresetApp
} from './helpers/preset-workspaces'
import {
  capturePanel,
  folder,
  press,
  project,
  withRepository
} from './helpers/project-resources-profile'
import { presetRunCount } from './helpers/project-resources-store'
import { expect, test } from './helpers/quirky-app'
import { createRecordingAgents, promptsOf } from './helpers/recording-agent'
import {
  guide,
  notes,
  OPEN,
  PRESET,
  saveReleaseResources,
  script,
  shell,
  tabsOf,
  WILL_OPEN
} from './helpers/release-preset'
import { switchToWorktree, waitForActiveWorktree } from './helpers/store'
import {
  arrangeTabs,
  DRAFT,
  draftOf,
  expectOnlyAdded,
  readTabLayout,
  terminalNames,
  watchWhatIsShown
} from './helpers/workspace-tab-layout'

test.skip(
  !existsSync(resolve('plugins/project-resources/quirky-plugin.json')),
  'Requires the Project Resources plugin package'
)

// OpenCode opens in a terminal, so its task is a process that can be counted.
const agents = createRecordingAgents(['opencode'])
test.afterAll(() => agents.remove())
let site: Awaited<ReturnType<typeof startMovedPageServer>>
test.beforeAll(async () => {
  site = await startMovedPageServer()
})
test.afterAll(() => site.stop())

async function makePresetInEditor(page: Page, frame: FrameLocator) {
  const presets = presetsIn(frame)
  await press(presets, 'New preset')
  await presets.locator('[data-control="preset-name"]').fill(PRESET)
  await press(presets, 'Add resource')
  const saved = presets.locator('#preset-resources')
  for (const name of [notes, script, guide]) {
    const choice = saved.getByRole('checkbox', { name, exact: true })
    await choice.dispatchEvent('click')
    await expect(choice).toBeChecked()
  }
  const required = presets.getByRole('checkbox', { name: `${notes} is required`, exact: true })
  await required.dispatchEvent('click')
  await expect(required).toBeChecked()
  await press(presets, 'Add terminal')
  await presets.locator('[data-control^="preset-title:"]').fill(shell)
  await capturePanel(page, frame, 'preset-editor')
  await press(presets, 'Save preset')
  await expect(frame.locator('#feedback')).toHaveText('Preset saved.')
}

/** Opens the preset twice in a workspace where someone is in the middle of an edit. */
async function openTwice(
  { page, userDataDir }: PresetApp,
  frame: FrameLocator,
  where: { id: string; place: string; workspace: string; root: string; draftId: string },
  capture: boolean
) {
  const { id, place, workspace, root, draftId } = where
  const processes = await watchProcesses(page)
  const runs = presetRunCount(userDataDir)
  const before = await readTabLayout(page, id)
  expect(before.tabs.filter(({ isPreview }) => isPreview)).toHaveLength(1)
  expect(before.tabs.filter(({ isPinned }) => isPinned)).toHaveLength(1)
  const expectDraftKept = async () => {
    expect(await draftOf(page, draftId)).toEqual({ text: DRAFT, isDirty: true })
    expect(await readFile(join(root, 'src/index.ts'), 'utf8')).toBe(FILES['src/index.ts'])
  }

  await previewPreset(frame, PRESET, place)
  await expectPreview(frame, [
    [notes, WILL_OPEN],
    [script, OPEN],
    [guide, WILL_OPEN],
    [shell, 'Needs your permission']
  ])
  if (capture) {
    await capturePanel(page, frame, 'preset-preview')
  }
  await expectOnlyAdded(page, id, before, [])
  expect(presetRunCount(userDataDir)).toBe(runs)

  await openButton(frame).evaluate((button: HTMLElement) => {
    button.click()
    button.click()
  })
  await expectReady(frame, { done: 3, total: 4, workspace })
  await expectResults(frame, [
    [notes, 'Opened'],
    [script, OPEN],
    [guide, 'Opened'],
    [shell, 'Not started']
  ])
  expect(presetRunCount(userDataDir)).toBe(runs + 1)
  await expectOnlyAdded(page, id, before, ['browser', 'editor'])
  expect(await processes.started()).toBe(0)

  await startTerminal(frame, shell)
  await expectReady(frame, { done: 4, total: 4, workspace })
  await expect.poll(processes.started, { timeout: 30_000 }).toBe(1)
  await expectOnlyAdded(page, id, before, ['browser', 'editor', 'terminal'])
  await expect.poll(() => terminalNames(page, id), { timeout: 30_000 }).toContain(shell)
  if (capture) {
    await capturePanel(page, frame, 'preset-results')
  }
  await expectDraftKept()
  await closePreset(frame)

  const after = await readTabLayout(page, id)
  const allOpen = [notes, script, guide, shell].map((name): [string, string] => [name, OPEN])
  await previewPreset(frame, PRESET, place)
  await expectPreview(frame, allOpen)
  await openButton(frame).dispatchEvent('click')
  await expectReady(frame, { done: 4, total: 4, workspace })
  await expectResults(frame, allOpen)
  await expectOnlyAdded(page, id, after, [])
  expect(await processes.started()).toBe(1)
  expect(await processes.ended()).toBe(0)
  expect(presetRunCount(userDataDir)).toBe(runs + 2)
  await expectDraftKept()
  await closePreset(frame)
}

test('opens a preset twice beside unsaved work in a new worktree and in a folder', async () => {
  test.setTimeout(480_000)
  await withRepository(async (base, repository) => {
    const record = join(base, 'setup-lines')
    const approvedSetup = await commitSetup(repository, record)
    await withPresetApp(test.info(), { base, repository }, {}, async (host) => {
      const { app, page, folderPath, userDataDir } = host
      await openFolder(page)
      const desk = await arrangeTabs(page, folder, folderPath)
      await saveReleaseResources(page, project, site.guide)
      const saved = await saveReleaseResources(page, folder, site.guide)
      await savePreset(page, folder, PRESET, [
        resourceStep(saved.notes, true),
        resourceStep(saved.script),
        resourceStep(saved.guide),
        terminalStep(shell)
      ])
      const created = await createUnopenedWorktree(page, approvedSetup)
      const { id, path: root } = created.worktree
      const place = `worktree:${id}`

      await test.step('a worktree that nobody opened yet gets no tab', async () => {
        const frame = await openPresets(page, project)
        await makePresetInEditor(page, frame)
        await previewPreset(frame, PRESET, place)
        const name = await placeName(page, project, place)
        await expect(frame.locator('#preset-problem')).toHaveText(
          `Open ${name} once first, so its setup and default tabs come first.`
        )
        await expect(openButton(frame)).toBeDisabled()
        await openButton(frame).dispatchEvent('click')
        expect((await readTabLayout(page, id)).tabs).toEqual([])
        expect(presetRunCount(userDataDir)).toBe(0)
        expect(await linesIn(record)).toEqual([])
        await closeResources(page)
      })

      const workspace = await placeName(page, project, place)
      await openCreatedWorktree(host, created)
      const setupOnce = ['server', 'setup', 'tests']
      await expect.poll(() => linesIn(record), { timeout: 60_000 }).toEqual(setupOnce)
      await expectShells(page, id, 3)
      const { draftId } = await arrangeTabs(page, id, root)
      const frame = await openPresets(page, project)
      const shown = await watchWhatIsShown({ app, page })

      await test.step('the new worktree keeps its setup, its tabs and the draft', () =>
        openTwice(host, frame, { id, place, workspace, root, draftId }, true))
      expect(await linesIn(record)).toEqual(setupOnce)

      await test.step('a folder without Git does the same from where it is', async () => {
        await openPresetsOfFolder(frame)
        const where = { id: folder, place: folder, workspace: FOLDER_NAME, root: folderPath }
        await openTwice(host, frame, { ...where, ...desk }, false)
      })
      expect(await linesIn(record)).toEqual(setupOnce)
      await shown.expectOnly(id)
    })
  })
})

/** Looks at the other project's home in the same panel, so no workspace is switched. */
async function openPresetsOfFolder(frame: FrameLocator) {
  await frame.getByLabel('Project or folder').selectOption(folder)
  await expect(
    presetsIn(frame).getByRole('button', { name: `Open preset ${PRESET}`, exact: true })
  ).toBeVisible({ timeout: 30_000 })
}

test('keeps one tab for a page that moved and holds the terminal back until it is accepted', async () => {
  test.setTimeout(300_000)
  await withRepository(async (base, repository) => {
    await withPresetApp(test.info(), { base, repository }, {}, async ({ page }) => {
      const board = 'Release board'
      const moved = 'Already open. This tab now shows another page.'
      const workspace = FOLDER_NAME
      await openFolder(page)
      const saved = await saveResource(page, folder, board, link(site.moved))
      await savePreset(page, folder, PRESET, [resourceStep(saved, true), terminalStep(shell)])
      const frame = await openPresets(page, folder)
      const processes = await watchProcesses(page)
      const open = async () => {
        await previewPreset(frame, PRESET, folder)
        await openButton(frame).dispatchEvent('click')
      }

      await open()
      await expectReady(frame, { done: 1, total: 2, workspace })
      await expectResults(frame, [
        [board, 'Opened'],
        [shell, 'Not started']
      ])
      await expect.poll(() => shownPages(page), { timeout: 30_000 }).toEqual([site.landed])
      await closePreset(frame)

      await open()
      await expectReady(frame, { done: 0, total: 2, workspace })
      await expectResults(frame, [
        [board, moved],
        [shell, 'Not started']
      ])
      const start = presetsIn(frame).getByRole('button', {
        name: `Start terminal: ${shell}`,
        exact: true
      })
      await expect(start).toBeDisabled()
      await expect(results(frame).nth(1)).toContainText('Open the required items first.')
      expect(await processes.started()).toBe(0)

      await press(presetsIn(frame), `Use this tab: ${board}`)
      await expectReady(frame, { done: 1, total: 2, workspace })
      await expect(start).toBeEnabled()
      await startTerminal(frame, shell)
      await expectReady(frame, { done: 2, total: 2, workspace })
      await expectResults(frame, [
        [board, OPEN],
        [shell, 'Terminal started']
      ])
      await expect.poll(processes.started, { timeout: 30_000 }).toBe(1)
      await closePreset(frame)

      await previewPreset(frame, PRESET, folder)
      await expectPreview(frame, [
        [board, OPEN],
        [shell, OPEN]
      ])
      await expect(presetsIn(frame).locator('[data-note]')).toHaveText(
        'This tab now shows another page'
      )
      expect(await shownPages(page)).toEqual([site.landed])
      expect(await tabsOf(page, folder, 'browser')).toHaveLength(1)
    })
  })
})

test('opens a page in a workspace behind the shown one without starting its terminals', async () => {
  test.setTimeout(300_000)
  await withRepository(async (base, repository) => {
    await withPresetApp(test.info(), { base, repository }, {}, async (host) => {
      const elsewhere = await waitForActiveWorktree(host.page)
      await openFolder(host.page)
      await addShells(host.page, folder, 3)
      const saved = await saveResource(host.page, folder, guide, link(site.moved))
      await savePreset(host.page, folder, PRESET, [resourceStep(saved)])
      await switchToWorktree(host.page, elsewhere)
      await endShells(host.page, folder, 3)
      // Only a workspace that wasn't shown since the start still has to be mounted.
      await host.relaunch()

      const { page } = host
      expect(await waitForActiveWorktree(page)).toBe(elsewhere)
      await expectShells(page, elsewhere, 1)
      const frame = await openPresets(page, folder)
      const processes = await watchProcesses(page)
      const layout = await readTabLayout(page, folder)
      expect(layout.tabs).toHaveLength(3)
      const connected = await connectedTo(page, folder)

      await previewPreset(frame, PRESET, folder)
      await expectPreview(frame, [[guide, WILL_OPEN]])
      await openButton(frame).dispatchEvent('click')
      await expectReady(frame, { done: 1, total: 1, workspace: FOLDER_NAME })
      // It was loaded, so the workspace behind is there now.
      await expect.poll(() => shownPages(page), { timeout: 30_000 }).toEqual([site.landed])
      await expectOnlyAdded(page, folder, layout, ['browser'])
      expect(await connectedTo(page, folder)).toEqual(connected)
      expect(await processes.started()).toBe(0)
    })
  })
})

/** What every page in the app shows now, after any redirect. */
const shownPages = (page: Page) =>
  page.evaluate(() =>
    Object.values(window.__store!.getState().browserPagesByWorkspace)
      .flat()
      .map(({ url }) => url)
  )

/** Goes through Start work, which is the only way to an agent. */
async function reviewAgent(frame: FrameLocator, agent: string, goal: string) {
  await press(presetsIn(frame), `Review start: ${agent}`)
  const start = frame.locator('#start')
  // The form is drawn again when its choices arrive, which would drop what was typed first.
  await expect(start.getByRole('button', { name: 'Preview', exact: true })).toBeEnabled({
    timeout: 30_000
  })
  await expect(start.getByRole('checkbox', { name: guide, exact: true })).toBeChecked()
  await start.getByLabel('Goal', { exact: true }).fill(goal)
  await press(start, 'Preview')
  await expect(start.getByRole('button', { name: 'Start agent', exact: true })).toBeEnabled({
    timeout: 30_000
  })
  return start
}

test('starts an agent only after its own review, and then keeps it', async () => {
  test.setTimeout(420_000)
  const options = {
    env: { PATH: agents.searchPath },
    settings: {
      disabledTuiAgents: [],
      agentCmdOverrides: { opencode: agents.commandOf('opencode') }
    }
  }
  await withRepository(async (base, repository) => {
    await withPresetApp(test.info(), { base, repository }, options, async ({ page }) => {
      const agent = 'OpenCode'
      const workspace = FOLDER_NAME
      const launched = async () => (await agents.launches()).length
      const elsewhere = await waitForActiveWorktree(page)
      await openFolder(page)
      // The agent's own tab must not take the place of the panel.
      await switchToWorktree(page, elsewhere)
      const saved = await saveResource(page, folder, guide, link(site.guide))
      await letAgentsUse(page, folder, saved)
      await savePreset(page, folder, PRESET, [resourceStep(saved), agentStep('opencode')])
      const frame = await openPresets(page, folder)

      await previewPreset(frame, PRESET, folder)
      await expectPreview(frame, [
        [guide, WILL_OPEN],
        [agent, 'Needs your permission']
      ])
      await openButton(frame).dispatchEvent('click')
      await expectReady(frame, { done: 1, total: 2, workspace })
      await expectResults(frame, [
        [guide, 'Opened'],
        [agent, 'Not started']
      ])

      const refused = await reviewAgent(frame, agent, 'Look into the slow runners')
      expect(await launched()).toBe(0)
      await press(refused, 'Cancel')
      await expect(frame.locator('#feedback')).toHaveText('Canceled. Nothing was started.')
      await press(refused, 'Cancel')
      await expect(refused).toBeHidden()
      await expectResults(frame, [
        [guide, 'Opened'],
        [agent, 'Not started. Canceled. Nothing was started.']
      ])
      expect(await launched()).toBe(0)

      const goal = 'Find out why the runners got slower'
      const approved = await reviewAgent(frame, agent, goal)
      await press(approved, 'Start agent')
      await expect(
        approved
          .locator('li[data-start][data-state="applied"]')
          .filter({ hasText: goal })
          .locator('[data-status]')
      ).toHaveText(/^Agent started\./, { timeout: 90_000 })
      await expect
        .poll(async () => (await agents.launches()).flatMap(promptsOf).length, { timeout: 30_000 })
        .toBe(1)
      await press(approved, 'Cancel')
      await expect(approved).toBeHidden()
      await expect(results(frame).nth(1).locator('[data-status]')).toHaveText(/^Agent started\./)
      await expectReady(frame, { done: 2, total: 2, workspace })
      await closePreset(frame)

      const allOpen: [string, string][] = [
        [guide, OPEN],
        [agent, OPEN]
      ]
      for (const run of ['second', 'third']) {
        await test.step(`the ${run} run keeps the agent`, async () => {
          await previewPreset(frame, PRESET, folder)
          await expectPreview(frame, allOpen)
          await openButton(frame).dispatchEvent('click')
          await expectReady(frame, { done: 2, total: 2, workspace })
          await expectResults(frame, allOpen)
          expect(await launched()).toBe(1)
          await closePreset(frame)
        })
      }
    })
  })
})
