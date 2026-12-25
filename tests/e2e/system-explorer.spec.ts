import type {
  ElectronApplication,
  FrameLocator,
  Locator,
  Page,
  TestInfo
} from '@stablyai/playwright-test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  cyclicWorkspace,
  TWIN_WORKSPACE
} from '../../plugins/code-intelligence/src/fixtures/explorer-workspace'
import { LAUNCH_APP } from '../../plugins/code-intelligence/src/fixtures/failing-flows'
import { APP_WORKSPACE } from '../../plugins/code-intelligence/src/fixtures/flow-workspace'
import {
  LOOP_RETRY,
  LOOP_WORKSPACE
} from '../../plugins/code-intelligence/src/fixtures/interrupted-loop-workspace'
import { profileDataDirectory } from '../../src/main/plugins/plugin-project-scopes'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import type {} from '../../src/preload/api-types'
import type { FolderWorkspace } from '../../src/shared/folder-workspace-types'
import type { ProjectGroup } from '../../src/shared/project-group-types'
import { mobilePluginPanelFrameSchema } from '../../src/shared/plugins/mobile-plugin-panel-wire'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../src/shared/quirky-profiles'
import { runCompiledQuirkyCli } from './helpers/compiled-quirky-cli'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { captureIssuePanel } from './helpers/issues-pilot'
import { openMobilePanelView } from './helpers/mobile-panel-view'
import { setDeviceProjects } from './helpers/paired-device-grants'
import {
  createDesktopMobilePairingOffer,
  launchPairedElectronClient
} from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { createSeededTestRepo } from './helpers/seeded-test-repo'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const pluginKey = 'quirky.code-intelligence'
const project = 'project:repo:release-app'
const folderId = '7b0f3c0e-8c5d-4d55-9d0c-0a4d4b9f2f62'
const folder = `folder:${folderId}`
const HANDLER_FILE = 'src/main/ipc/plugins.ts'
const HANDLER = 'registerPlugins>@handle'
/** Enough channels for many pages. Each one calls the next, in a circle. */
const RING = 600
const PAGE = 50

async function writeFiles(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
}

async function seedProfile(userDataDir: string, repository: string) {
  const directory = await realpath(userDataDir)
  const now = Date.now()
  const group: ProjectGroup = {
    id: 'notes',
    name: 'Notes',
    parentPath: directory,
    parentGroupId: null,
    createdFrom: 'folder-scan',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: now,
    updatedAt: now
  }
  const workspace: FolderWorkspace = {
    id: folderId,
    name: 'Release desk',
    folderPath: join(directory, 'release-desk'),
    projectGroupId: group.id,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now
  }
  await writeFiles(workspace.folderPath, APP_WORKSPACE)
  const file = join(userDataDir, 'quirky-data.json')
  const profile = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(
    file,
    JSON.stringify({
      ...profile,
      repos: [
        {
          id: 'release-app',
          path: repository,
          displayName: 'Release app',
          badgeColor: 'blue',
          addedAt: 1
        }
      ],
      projectGroups: [group],
      folderWorkspaces: [workspace],
      settings: {
        ...profile.settings,
        pluginSystemEnabled: true,
        pluginProjectGrants: { [pluginKey]: [folder, project] }
      }
    })
  )
}

/** The release that ships with the app is installed after the start, so it can take a moment. */
async function approve(page: Page) {
  await expect(async () => {
    const approved = await page.evaluate(async (key) => {
      const plugin = (await window.api.plugins.list()).find((one) => one.pluginKey === key)
      if (!plugin?.consentFingerprint) {
        return false
      }
      await window.api.plugins.consent({
        pluginKey: key,
        reviewedFingerprint: plugin.consentFingerprint,
        decision: 'approve'
      })
      return true
    }, pluginKey)
    expect(approved).toBe(true)
  }).toPass({ timeout: 30_000 })
}

/** Everything a panel of this window asks its host, with the time and the size of each answer. */
const recordPanelCalls = (app: ElectronApplication) =>
  app.evaluateHandle(({ ipcMain }) => {
    type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown
    const channel = 'plugins:panelAction'
    const registry = Reflect.get(ipcMain, '_invokeHandlers')
    const original: InvokeHandler | undefined =
      registry instanceof Map ? registry.get(channel) : undefined
    if (typeof original !== 'function') {
      throw new Error(`Missing ${channel} handler`)
    }
    const calls: { request: string; bytes: number; ms: number }[] = []
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event, ...args) => {
      const call = { request: JSON.stringify(args[0]), bytes: 0, ms: 0 }
      calls.push(call)
      const started = performance.now()
      const reply = await original(event, ...args)
      call.ms = Math.round(performance.now() - started)
      call.bytes = Buffer.byteLength(JSON.stringify(reply))
      return reply
    })
    return calls
  })

const invocation = z.object({ params: z.object({ id: z.string() }) })

async function commandsOf(calls: Awaited<ReturnType<typeof recordPanelCalls>>) {
  return (await calls.jsonValue()).flatMap(({ request, bytes, ms }) => {
    const parsed = invocation.safeParse(JSON.parse(request))
    return parsed.success ? [{ command: parsed.data.params.id, bytes, ms }] : []
  })
}

/** When each index was built. Empty before anybody asked for one. */
function indexesOf(userDataDir: string) {
  const file = join(
    profileDataDirectory(
      getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, userDataDir),
      pluginKey
    ),
    'code-intelligence.db'
  )
  if (!existsSync(file)) {
    return []
  }
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return db
      .prepare(
        'SELECT workspace_id, generation_id, published_ticket, next_ticket FROM partitions ORDER BY id'
      )
      .all()
  } finally {
    db.close()
  }
}

async function openFromWorkspace(page: Page, worktreeId: string): Promise<FrameLocator> {
  await page.locator(`[data-worktree-id="${worktreeId}"]`).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'System Explorer', exact: true }).click()
  const frame = page.frameLocator('iframe[title="System Explorer"]')
  await expect(frame.locator('#scope option')).toHaveCount(2, { timeout: 30_000 })
  await settled(frame)
  return frame
}

const settled = (frame: FrameLocator) =>
  expect(frame.locator('main[aria-busy="true"], [role="treeitem"][aria-busy="true"]')).toHaveCount(
    0,
    { timeout: 30_000 }
  )

/** Native pointer coordinates in hidden Electron can miss a sandboxed frame. */
async function press(frame: FrameLocator, name: string) {
  const button = frame.getByRole('button', { name, exact: true })
  await expect(button).toBeEnabled()
  await button.dispatchEvent('click')
}

/** A hidden window's frame can hold the keyboard while its document has no window focus. */
const expectKeyboardOn = (target: Locator) =>
  expect.poll(() => target.evaluate((element) => element === document.activeElement)).toBe(true)

const question = (frame: FrameLocator) => frame.locator('#question')
const names = (frame: FrameLocator) => frame.locator('#tree .name')
const item = (frame: FrameLocator, name: string) =>
  frame.locator('#tree').getByText(name, { exact: true }).locator('..')

/** Sends a key to the item that has the keyboard, and never moves it there first. */
async function key(frame: FrameLocator, name: string) {
  const current = frame.locator('#tree [tabindex="0"]')
  await expectKeyboardOn(current)
  await current.press(name)
  await settled(frame)
}

/** Goes down to the next item of this name, as a person with only a keyboard would. */
async function goTo(frame: FrameLocator, name: string) {
  const selected = frame.locator('[role="treeitem"][aria-selected="true"] .name')
  for (let moves = 0; moves < 40 && (await selected.textContent()) !== name; moves += 1) {
    await key(frame, 'ArrowDown')
  }
  await expect(selected).toHaveText(name)
}

async function search(frame: FrameLocator, text: string, words = text) {
  await question(frame).fill(text)
  await question(frame).press('Enter')
  await expect(frame.locator('#resolved')).toContainText(words)
  await settled(frame)
}

async function build(frame: FrameLocator) {
  await press(frame, 'Build index')
  await expect(frame.getByRole('button', { name: 'Update index', exact: true })).toBeVisible({
    timeout: 120_000
  })
  await settled(frame)
}

const failureView = (frame: FrameLocator) =>
  frame.getByRole('region', { name: 'What if a step fails' })
const addCheck = (frame: FrameLocator, name: string | RegExp = /^Add to review notes: /) =>
  failureView(frame).getByRole('button', { name })

/** Asks what happens if the selected step fails, with the keyboard. */
async function showLostAnswer(frame: FrameLocator) {
  await frame.locator('#fault').selectOption('lost_acknowledgement')
  await frame.getByRole('button', { name: 'Show what happens', exact: true }).press('Enter')
  await expect(addCheck(frame).first()).toBeVisible({ timeout: 30_000 })
}

async function capture(page: Page, frame: FrameLocator, name: string) {
  const cdp = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, cdp, name, frame)
  } finally {
    await cdp.detach()
  }
}

const shownEditor = (page: Page) =>
  page.evaluate(() => {
    const { activeFileId, activeTabType, openFiles, editorCursorLine } = window.__store!.getState()
    const file = openFiles.find(({ id }) => id === activeFileId)
    return {
      tab: activeTabType,
      path: file?.relativePath,
      mode: file?.mode,
      line: file && editorCursorLine[file.id]
    }
  })

async function returnToExplorer(page: Page) {
  await page.evaluate(() => {
    const state = window.__store!.getState()
    const tab = Object.values(state.unifiedTabsByWorktree)
      .flat()
      .find(({ contentType }) => contentType === 'plugin')
    if (!tab) {
      throw new Error('The explorer has no tab')
    }
    state.activateTab(tab.id)
    state.setActiveTabType('plugin', tab.worktreeId)
  })
}

async function closeExplorer(page: Page) {
  await page.evaluate(() => {
    const state = window.__store!.getState()
    const tab = Object.values(state.unifiedTabsByWorktree)
      .flat()
      .find(({ contentType }) => contentType === 'plugin')
    state.closeUnifiedTab(tab!.id)
  })
  await expect(page.locator('iframe[title="System Explorer"]')).toHaveCount(0)
}

async function withRepository(run: (repository: string) => Promise<void>) {
  const repository = createSeededTestRepo({ publishPath: false })
  try {
    await run(repository)
  } finally {
    await rm(repository, { recursive: true, force: true })
  }
}

async function explore(testInfo: TestInfo, repository: string) {
  await writeFiles(repository, { ...cyclicWorkspace(RING), ...TWIN_WORKSPACE, ...APP_WORKSPACE })
  execFileSync('git', ['add', '-A'], { cwd: repository })
  execFileSync('git', ['commit', '-qm', 'Add the system to explore'], { cwd: repository })
  // A line that is not committed gives the cited handler a diff to open.
  const handler = join(repository, HANDLER_FILE)
  await writeFile(handler, `// Not committed yet.\n${await readFile(handler, 'utf8')}`)

  const session = createRestartSession(testInfo)
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    await seedProfile(session.userDataDir, repository)
    running = await session.launch()
    const { app, page } = running
    await waitForSessionReady(page)
    const worktree = await waitForActiveWorktree(page)
    const calls = await recordPanelCalls(app)
    await approve(page)
    // A throttled hidden window paints too rarely for the editor to scroll to a line.
    const browserWindow = await app.browserWindow(page)
    await browserWindow.evaluate((window) => window.webContents.setBackgroundThrottling(false))

    const frame = await openFromWorkspace(page, worktree)
    await expect(frame.locator('#feedback')).toContainText('not indexed yet')
    expect(indexesOf(session.userDataDir)).toEqual([])
    await press(frame, 'Build index')
    await press(frame, 'Stop')
    await expect(frame.locator('#feedback')).toContainText('Stopped.')
    await expect
      .poll(async () =>
        (await commandsOf(calls)).find(({ command }) => command === 'explorer.cancel')
      )
      .toMatchObject({ bytes: expect.any(Number) })
    await build(frame)
    await expect(frame.locator('#feedback')).toHaveText(`${PAGE} capabilities, and there are more.`)
    await expect(frame.locator('.item.capability')).toHaveCount(PAGE)

    // From here to the handler and back, everything is done with the keyboard.
    await question(frame).focus()
    await search(frame, 'What relies on plugins:list?', 'plugins:list')
    await expect(frame.locator('#direction')).toHaveValue('used_by')
    await expect(names(frame)).toHaveText(['src/main/ipc', 'plugins:list'])
    await expectKeyboardOn(question(frame))
    await question(frame).press('ArrowDown')
    await key(frame, 'ArrowDown')
    await key(frame, 'ArrowRight')
    await key(frame, 'ArrowDown')
    await expectKeyboardOn(item(frame, HANDLER))
    await capture(page, frame, 'system-explorer-handler')
    await key(frame, 'Escape')
    await expectKeyboardOn(question(frame))
    await expect(question(frame)).toHaveValue('What relies on plugins:list?')

    // The source and the diff open in the app, through references that the host made.
    await question(frame).press('ArrowDown')
    await goTo(frame, `${HANDLER_FILE}:6`)
    await key(frame, 'Enter')
    await expect(frame.locator('#source .cited')).toContainText("ipcMain.handle('plugins:list'")
    await press(frame, 'Open file')
    await expect
      .poll(() => shownEditor(page))
      .toMatchObject({ tab: 'editor', path: HANDLER_FILE, line: 6 })
    await returnToExplorer(page)
    await expect(item(frame, `${HANDLER_FILE}:6`)).toHaveAttribute('aria-selected', 'true')
    await expect(frame.locator('#crumbs button')).toHaveText([
      'src/main/ipc',
      'plugins:list',
      HANDLER,
      `${HANDLER_FILE}:6`
    ])
    await press(frame, 'Open changes')
    await expect.poll(() => shownEditor(page)).toMatchObject({ path: HANDLER_FILE, mode: 'diff' })
    await returnToExplorer(page)

    // A reference that was fine when it was shown is checked again when it is used.
    const cited = await readFile(handler, 'utf8')
    await writeFile(handler, 'export {}\n')
    await press(frame, 'Open file')
    await expect(frame.getByRole('alert')).toContainText('This source changed')
    await item(frame, `${HANDLER_FILE}:6`).dispatchEvent('click')
    await expect(frame.locator('#source .state')).toContainText('This source changed')
    await expect(frame.locator('#source pre')).toHaveCount(0)
    await rm(handler)
    await item(frame, `${HANDLER_FILE}:6`).dispatchEvent('click')
    await expect(frame.locator('#source .state')).toContainText('no longer in the workspace')
    await writeFile(handler, cited)

    await search(frame, 'items:save')
    await question(frame).press('ArrowDown')
    await goTo(frame, 'items:save')
    await key(frame, 'Enter')
    await expect(item(frame, 'registerNotes>@handle')).toHaveAttribute('aria-expanded', 'false')
    await expect(item(frame, 'registerTasks>@handle')).toHaveAttribute('aria-expanded', 'false')
    await expect(names(frame)).toContainText(['2 places answer this name. Open the one to follow.'])
    await goTo(frame, 'registerTasks>@handle')
    await key(frame, 'ArrowRight')
    await goTo(frame, 'Leads to')
    await key(frame, 'ArrowRight')
    await expect(names(frame)).toContainText(['saveTask'])
    await expect(names(frame).filter({ hasText: 'saveNote' })).toHaveCount(0)
    await expect(item(frame, 'registerNotes>@handle')).toHaveClass(/\bdim\b/)
    const list = await names(frame).allTextContents()
    await press(frame, 'Diagram')
    await expect(names(frame)).toHaveText(list)
    await expect(frame.locator('#lines path')).toHaveCount(list.length - 1)
    await capture(page, frame, 'system-explorer-diagram')
    await press(frame, 'List')

    await search(frame, `ring:step-${RING - 1}`)
    await question(frame).press('ArrowDown')
    for (const name of [`ring:step-${RING - 1}`, 'Leads to', `step${RING - 1}`, 'step0', 'step1']) {
      await goTo(frame, name)
      await key(frame, 'ArrowRight')
    }
    const commands = await commandsOf(calls)
    const pages = commands.filter(({ command }) =>
      ['explorer.capabilities', 'explorer.handlers', 'explorer.steps'].includes(command)
    )
    for (const { command, bytes } of pages) {
      expect(bytes, command).toBeLessThan(64 * 1024)
    }
    // The ring has hundreds of steps, and one page was asked for each place that was opened.
    expect(commands.filter(({ command }) => command === 'explorer.steps')).toHaveLength(5)
    await testInfo.attach('system-explorer-pages.json', {
      body: JSON.stringify(commands, null, 2),
      contentType: 'application/json'
    })

    // Without this project, nothing that was read from it may stay on the screen.
    await page.evaluate((grant) => window.api.plugins.grantProjects?.(grant), {
      pluginKey,
      projectKeys: [folder]
    })
    await expect(async () => {
      if (await frame.locator('#search button').isVisible()) {
        await press(frame, 'Search')
      }
      await expect(frame.locator('main')).not.toContainText('ring:step', { timeout: 1000 })
      await expect(frame.locator('main')).not.toContainText('Release app', { timeout: 1000 })
    }).toPass({ timeout: 30_000 })
  } finally {
    await session.dispose(running?.app)
  }
}

/** Nothing of this plugin may run because the app or another project starts. */
async function startWithoutExploring(testInfo: TestInfo, repository: string) {
  await writeFiles(repository, { ...TWIN_WORKSPACE, ...APP_WORKSPACE })
  const session = createRestartSession(testInfo)
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    await seedProfile(session.userDataDir, repository)
    running = await session.launch()
    let { page } = running
    await waitForSessionReady(page)
    const worktree = await waitForActiveWorktree(page)
    await approve(page)
    let frame = await openFromWorkspace(page, worktree)
    await build(frame)
    const built = indexesOf(session.userDataDir)
    expect(built).toHaveLength(1)
    await closeExplorer(page)

    await session.close(running.app)
    running = undefined
    await writeFile(join(repository, 'src', 'later.ts'), 'export const later = 1\n')
    running = await session.launch()
    page = running.page
    const calls = await recordPanelCalls(running.app)
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    await expect
      .poll(() =>
        page.evaluate(
          async (key) =>
            (await window.api.plugins.list()).find((one) => one.pluginKey === key)?.status,
          pluginKey
        )
      )
      .toMatch(/^(idle|running)$/)
    expect(await commandsOf(calls)).toEqual([])
    expect(indexesOf(session.userDataDir)).toEqual(built)

    // The old index opens as it was, and says that it is old.
    frame = await openFromWorkspace(page, worktree)
    await expect(frame.locator('#freshness')).toContainText('Files changed after')
    await expect(names(frame)).toContainText(['plugins:list'])
    expect(indexesOf(session.userDataDir)).toEqual(built)
    expect((await commandsOf(calls)).map(({ command }) => command)).not.toContain(
      'explorer.refresh'
    )
    await capture(page, frame, 'system-explorer-stale')

    const setEnabled = (enabled: boolean) =>
      page.evaluate((input) => window.api.plugins.setEnabled(input), { pluginKey, enabled })
    await setEnabled(false)
    await expect(page.locator('iframe[title="System Explorer"]')).toHaveCount(0)
    await page.locator(`[data-worktree-id="${worktree}"]`).first().click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'Copy', exact: true })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'System Explorer', exact: true })).toHaveCount(
      0
    )
    await page.keyboard.press('Escape')
    await setEnabled(true)
    frame = await openFromWorkspace(page, worktree)
    await expect(names(frame)).toContainText(['plugins:list'])
  } finally {
    await session.dispose(running?.app)
  }
}

/** A device explores a folder that is on its host, and gets no source of it. */
async function exploreRemoteFolder(testInfo: TestInfo, repository: string) {
  const host = await launchHeadlessPairedRuntimeHost({
    pairingScope: 'runtime',
    prepareProfile: (directory) => seedProfile(directory, repository)
  })
  try {
    type Listed = { pluginKey: string; consentFingerprint: string | null }
    await expect(async () => {
      const { result } = await host.client.call<Listed[]>('plugins.list')
      const reviewedFingerprint = result.find(
        (one) => one.pluginKey === pluginKey
      )?.consentFingerprint
      expect(reviewedFingerprint).toBeTruthy()
      await host.client.call('plugins.consent', {
        pluginKey,
        reviewedFingerprint,
        decision: 'approve'
      })
    }).toPass({ timeout: 30_000 })
    await host.client.call('terminal.create', {
      worktree: `path:${repository}`,
      title: 'Release workspace'
    })
    const client = await launchPairedElectronClient(host.offer, testInfo, 'paired System Explorer')
    try {
      const { page } = client
      await expect
        .poll(() =>
          page.evaluate(
            ({ path, env }) => {
              const state = window.__store!.getState()
              const repo = state.repos.find((row) => row.path === path)
              const id = repo && state.worktreesByRepo[repo.id]?.[0]?.id
              if (id) {
                state.setActiveWorktree(id, `runtime:${env}`)
              }
              return Boolean(id)
            },
            { path: repository, env: client.environmentId }
          )
        )
        .toBe(true)
      await setDeviceProjects(host, pluginKey, [folder])
      await page.getByRole('button', { name: 'New tab', exact: true }).first().click()
      await page.getByRole('menuitem', { name: 'Host plugin: System Explorer' }).click()
      const frame = page.frameLocator('iframe[title="System Explorer"]')
      await expect(frame.locator('#scope option')).toHaveText(['Release desk'], { timeout: 30_000 })
      await settled(frame)
      await build(frame)
      await search(frame, 'plugins:list')
      await question(frame).press('ArrowDown')
      await key(frame, 'ArrowDown')
      await key(frame, 'ArrowRight')
      await goTo(frame, `${HANDLER_FILE}:5`)
      await key(frame, 'Enter')
      await expect(frame.locator('#source .state')).toHaveText(
        'Open this on the computer that has the workspace.'
      )
      await expect(frame.locator('#source pre')).toHaveCount(0)
      await expect(frame.getByRole('button', { name: 'Open file', exact: true })).toHaveCount(0)
      await capture(page, frame, 'system-explorer-paired')

      await goTo(frame, 'Leads to')
      await key(frame, 'ArrowRight')
      await goTo(frame, 'listPlugins')
      await showLostAnswer(frame)
      await expect(failureView(frame)).toContainText(
        'What if listPlugins was carried out, and its answer is lost?'
      )
      await capture(page, frame, 'system-explorer-failure-paired')
      const notes = async () => {
        const { result } = await host.client.call<{ folderWorkspaces: FolderWorkspace[] }>(
          'folderWorkspace.list'
        )
        return result.folderWorkspaces.flatMap(({ diffComments }) => diffComments ?? [])
      }
      expect(await notes()).toEqual([])
      await addCheck(frame, 'Add to review notes: It is started once').press('Enter')
      await expect(frame.locator('#feedback')).toContainText('Added to the review notes')
      expect(await notes()).toMatchObject([{ worktreeId: folder, filePath: HANDLER_FILE }])

      await setDeviceProjects(host, pluginKey, [])
      await addCheck(frame).first().press('Enter')
      await expect(frame.getByRole('alert')).toContainText("Couldn't reach Code Intelligence")
      await expect(failureView(frame)).toBeHidden()
      expect(await notes()).toHaveLength(1)
      await expect(frame.locator('main')).not.toContainText('plugins:list')
      await expect(frame.locator('main')).not.toContainText('Release desk')
    } finally {
      await client.dispose()
    }
  } finally {
    await host.dispose()
  }
}

const RECORDED = 'plugins/code-intelligence/src/fixtures/interrupted-loop'
const STEP_MANIFEST = 'loop-steps.json'
const MISSING = 'No span here, so it is not known whether this ran'

/** Asks for one recorded run as an agent would, and answers as its owner in Needs you. */
async function importRun(
  page: Page,
  callTool: (name: string, input: unknown) => Promise<unknown>,
  { workspaceId, commit, name }: { workspaceId: string; commit: string; name: string }
) {
  // Whoever exported the run recorded the commit it was built from. Here that is this repository's.
  const text = (await readFile(join(RECORDED, `${name}.json`), 'utf8')).replaceAll(
    'a'.repeat(40),
    commit
  )
  const { approvalId } = z.object({ approvalId: z.string() }).parse(
    await callTool('request_observations', {
      binding: {
        workspaceId,
        source: 'loop-recovery',
        environment: 'ci',
        run: name === 'recovered' ? 'loop-send-before-writing' : 'loop-send-after-writing',
        build: { kind: 'commit', digest: commit }
      }
    })
  )
  const inbox = page.getByTestId('needs-you-panel')
  if (!(await inbox.isVisible())) {
    await page.locator('[data-rail-tool="needs-you"]').click()
  }
  const row = inbox.locator('[data-needs-you-row]').filter({ hasText: 'loop-recovery' })
  await row.getByRole('button', { name: 'Review before deciding', exact: true }).click()
  await inbox.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(row).toHaveCount(0, { timeout: 15_000 })
  const status = z.object({ approvals: z.array(z.object({ state: z.string() })) })
  await expect
    .poll(
      async () =>
        status.parse(await callTool('observation_status', { approvalId })).approvals[0]?.state
    )
    .toBe('active')
  expect(await callTool('import_observations', { approvalId, export: { text } })).toMatchObject({
    receipt: { accepted: 4, rejected: 0 }
  })
}

const recordedPath = (frame: FrameLocator) => frame.getByRole('region', { name: 'Recorded path' })

async function showRun(frame: FrameLocator, run: string) {
  const option = frame.locator('#run option').filter({ hasText: run })
  await expect(option).toHaveCount(1)
  await frame.locator('#run').selectOption((await option.getAttribute('value')) ?? '')
  await frame.locator('#run-files').fill(STEP_MANIFEST)
  await frame.locator('#run-files').press('Enter')
}

/** Opens the path from the channel down to both functions that record spans, with the keyboard. */
async function openLoop(frame: FrameLocator) {
  await search(frame, 'loops:retry')
  await question(frame).press('ArrowDown')
  for (const name of [
    'loops:retry',
    'Leads to',
    'relaunchLoopAgent',
    'relaunchAgentInNewTab',
    'deliverIterationPrompt'
  ]) {
    await goTo(frame, name)
    if (name !== 'relaunchAgentInNewTab') {
      await key(frame, 'ArrowRight')
    }
  }
  await expect(names(frame)).toContainText(['relaunchAgentInNewTab', 'sendAgentPrompt'])
}

/** Shows the failed run in the phone's panel document, and takes the phone's grant away again. */
async function showRunOnPhone(host: Parameters<typeof setDeviceProjects>[0], desktop: Page) {
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(desktop))
  try {
    const socket = await phone.openSocket()
    const request = async (method: string, params: unknown) => {
      const id = randomUUID()
      socket.send(id, method, params)
      const reply = () => socket.frames.find((one) => one.id === id)
      await expect
        .poll(reply, { timeout: 30_000, intervals: [10, 30, 100] })
        .toMatchObject({ ok: true })
      return reply()?.result
    }
    await setDeviceProjects(host, pluginKey, [project])
    const handle = randomUUID()
    const ready = mobilePluginPanelFrameSchema.parse(
      await request('plugins.mobile.panelOpen', { handle, pluginKey, panelId: 'explorer' })
    )
    if (ready.type !== 'ready') {
      throw new Error('System Explorer did not open on the phone')
    }
    const page = await openMobilePanelView(host.app, request, handle, ready, 'System Explorer')
    try {
      const frame = page.frameLocator('iframe[title="System Explorer"]')
      await expect(frame.locator('#scope option')).toHaveCount(1, { timeout: 30_000 })
      await settled(frame)
      await openLoop(frame)
      await showRun(frame, 'loop-send-after-writing')
      const recorded = recordedPath(frame)
      await expect(recorded).toContainText('Recorded: 1. Unclear: 0.')
      await expect(recorded).toContainText('Repeated by Span 4.')
      await expect(item(frame, 'relaunchAgentInNewTab')).toContainText(MISSING)
      expect(
        await frame.locator('html').evaluate((root) => root.scrollWidth <= root.clientWidth)
      ).toBe(true)
      await recorded.scrollIntoViewIfNeeded()
      await capture(page, frame, 'system-explorer-recorded-phone')

      await setDeviceProjects(host, pluginKey, [])
      await press(frame, 'Search')
      await expect(frame.getByRole('alert')).toContainText("Couldn't reach Code Intelligence")
      await expect(recorded).toBeHidden()
      await expect(frame.locator('#observe')).toBeHidden()
      await expect(frame.locator('main')).not.toContainText('Span ')
    } finally {
      await page.close()
    }
  } finally {
    phone.dispose()
  }
}

/** Puts a recovered and a failed run of the interrupted Loop beside the code of their commit. */
async function showRecordedRuns(testInfo: TestInfo, repository: string) {
  await writeFiles(repository, {
    ...LOOP_WORKSPACE,
    ...LOOP_RETRY,
    [STEP_MANIFEST]: await readFile(join(RECORDED, 'steps.json'), 'utf8')
  })
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim()
  git('add', '-A')
  git('commit', '-qm', 'Add the Loop that was interrupted')
  const commit = git('rev-parse', 'HEAD')

  const session = createRestartSession(testInfo)
  const callTool = async (name: string, input: unknown) => {
    const command = ['plugin', 'call', pluginKey, name, '--project', project]
    const { json, stderr } = await runCompiledQuirkyCli(
      session.userDataDir,
      command.concat('--input', JSON.stringify(input), '--json')
    )
    expect(json, stderr).toMatchObject({ ok: true })
    return z.object({ value: z.unknown() }).parse(json).value
  }
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    await seedProfile(session.userDataDir, repository)
    running = await session.launch()
    let { page } = running
    await waitForSessionReady(page)
    const worktree = await waitForActiveWorktree(page)
    await approve(page)
    let frame = await openFromWorkspace(page, worktree)
    const [workspaceId] = z
      .tuple([z.string()])
      .rest(z.unknown())
      .parse(JSON.parse(await frame.locator('#index').inputValue()))
    const choose = (tree: 'working' | 'head') =>
      frame.locator('#index').selectOption(JSON.stringify([workspaceId, tree, null, null]))
    const update = async () => {
      await press(frame, 'Update index')
      await expect(frame.locator('#feedback')).toHaveText('1 capabilities.', { timeout: 120_000 })
      await settled(frame)
    }
    await expect(frame.locator('#observe')).toBeHidden()
    await importRun(page, callTool, { workspaceId, commit, name: 'recovered' })
    await importRun(page, callTool, { workspaceId, commit, name: 'failed' })

    await choose('head')
    await build(frame)
    await openLoop(frame)
    const before = 'loop-send-before-writing'
    await showRun(frame, before)
    const recorded = recordedPath(frame)
    await expect(recorded).toContainText('Recorded: 2. Unclear: 0.')
    await expect(recorded).toContainText('Spans here: 4 of 4.')
    await expect(recorded).toContainText(commit.slice(0, 7))
    await expect(item(frame, 'relaunchAgentInNewTab')).toHaveAttribute('data-observed', 'observed')
    await expect(item(frame, 'sendAgentPrompt')).toContainText('Recorded: Span 1, Span 3')
    await capture(page, frame, 'system-explorer-recorded-recovery')
    const recovered = await recorded.textContent()

    // The span of the launch was left out of this run, which says nothing about the launch.
    await showRun(frame, 'loop-send-after-writing')
    await expect(recorded).toContainText('Recorded: 1. Unclear: 0.')
    await expect(recorded).toContainText('Spans here: 4 of 5.')
    await expect(recorded).toContainText('Numbers missing from the sequence: 3.')
    await expect(recorded).toContainText(
      'Span 1 reported an error. Whether its work was done is not known. Repeated by Span 4.'
    )
    await expect(item(frame, 'relaunchAgentInNewTab')).toHaveAttribute('data-observed', 'unknown')
    await expect(item(frame, 'relaunchAgentInNewTab')).toContainText(MISSING)
    await expect(item(frame, 'sendAgentPrompt')).toContainText('Recorded: Span 1, Span 4')
    await press(frame, 'Show evidence for sendAgentPrompt')
    await expect(recorded).toContainText(/Span 1 · [\d.]+ ms · Trace/)
    await press(frame, 'Diagram')
    await expect(item(frame, 'relaunchAgentInNewTab')).toContainText(MISSING)
    await capture(page, frame, 'system-explorer-recorded-failure')
    await press(frame, 'List')
    const { app } = running
    await showRunOnPhone({ app, env: {}, userDataDir: session.userDataDir }, page)

    // Another version of the code takes the whole path with it.
    await choose('working')
    await expect(recorded).toBeHidden()
    await expect(frame.locator('[data-observed]')).toHaveCount(0)
    await choose('head')
    await settled(frame)
    await closeExplorer(page)

    await session.close(running.app)
    running = undefined
    running = await session.launch()
    page = running.page
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    frame = await openFromWorkspace(page, worktree)
    await choose('head')
    await settled(frame)
    await openLoop(frame)
    await showRun(frame, before)
    await expect(recordedPath(frame)).toContainText('Recorded: 2. Unclear: 0.')
    expect(await recordedPath(frame).textContent()).toBe(recovered)

    // The same files in a later commit are another build, which this run says nothing about.
    git('commit', '-q', '--allow-empty', '-m', 'Release again')
    await update()
    await expect(recordedPath(frame)).toBeHidden()
    await openLoop(frame)
    await showRun(frame, before)
    await expect(frame.getByRole('alert')).toContainText('recorded another build than this index')
    await expect(frame.locator('[data-observed]')).toHaveCount(0)

    git('reset', '-q', '--hard', commit)
    await update()
    await openLoop(frame)
    await showRun(frame, before)
    await expect(recordedPath(frame)).toContainText('Recorded: 2. Unclear: 0.')
    await callTool('erase_observations', { approvalId: 'all' })
    // Nobody touches the panel. A hidden window can make its next look wait for a minute.
    await expect(recordedPath(frame)).toBeHidden({ timeout: 90_000 })
    await expect(frame.getByRole('alert')).toContainText('no longer available')
    await expect(frame.locator('#observe')).toBeHidden()
    await expect(frame.locator('[data-observed]')).toHaveCount(0)
    await expect(frame.locator('main')).not.toContainText('Span ')
    await capture(page, frame, 'system-explorer-recorded-erased')
  } finally {
    await session.dispose(running?.app)
  }
}

const notesOf = (page: Page, worktreeId: string) =>
  page.evaluate(
    (id) =>
      Object.values(window.__store!.getState().worktreesByRepo)
        .flat()
        .find((worktree) => worktree.id === id)?.diffComments ?? [],
    worktreeId
  )

/** Goes from a lost answer to the launch it can repeat, and keeps one of the checks for it. */
async function examineFailure(testInfo: TestInfo, repository: string) {
  await writeFiles(repository, LAUNCH_APP)
  execFileSync('git', ['add', '-A'], { cwd: repository })
  execFileSync('git', ['commit', '-qm', 'Add a launch that is asked for again'], {
    cwd: repository
  })
  const session = createRestartSession(testInfo)
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    await seedProfile(session.userDataDir, repository)
    running = await session.launch()
    const { app, page } = running
    await waitForSessionReady(page)
    const worktree = await waitForActiveWorktree(page)
    const calls = await recordPanelCalls(app)
    await approve(page)
    const frame = await openFromWorkspace(page, worktree)
    await build(frame)
    await search(frame, 'runs:launch')
    await question(frame).press('ArrowDown')
    for (const name of ['runs:launch', 'Leads to', 'launch']) {
      await goTo(frame, name)
      await key(frame, 'ArrowRight')
    }
    await goTo(frame, 'workers.start')

    const before = (await commandsOf(calls)).length
    const built = indexesOf(session.userDataDir)
    await showLostAnswer(frame)
    const shown = failureView(frame)
    await expect(shown).toContainText('A retry can start workers.start twice')
    await expect(shown).toContainText('limit MAX_ATTEMPTS = 3')
    await expect(shown).toContainText('No test in this index leads to this code.')
    await expect(shown).toContainText('Nobody approved them')
    await expect(addCheck(frame)).toHaveCount(4)
    await expectKeyboardOn(shown.getByRole('heading', { level: 2 }))
    await capture(page, frame, 'system-explorer-failure')

    const risk = shown.getByRole('button', { name: /^Show src\/launch\.ts:/ }).first()
    await risk.press('Enter')
    await expect(frame.locator('#source pre')).toBeVisible()
    await expectKeyboardOn(risk)
    await risk.press('Escape')
    await expect(frame.locator('#source')).toBeHidden()
    await expectKeyboardOn(risk)
    await risk.press('Escape')
    await expect(shown).toBeHidden()
    await expectKeyboardOn(item(frame, 'workers.start'))

    // Reading and dismissing it asked three questions, and changed nothing.
    expect((await commandsOf(calls)).slice(before).map(({ command }) => command)).toEqual([
      'explorer.failure',
      'explorer.checks',
      'explorer.source'
    ])
    expect(indexesOf(session.userDataDir)).toEqual(built)
    expect(await notesOf(page, worktree)).toEqual([])

    await showLostAnswer(frame)
    await addCheck(frame, 'Add to review notes: It is started once').press('Enter')
    await expect(frame.locator('#feedback')).toContainText('Added to the review notes')
    await expect.poll(() => notesOf(page, worktree)).toHaveLength(1)
    const [note] = await notesOf(page, worktree)
    expect(note).toMatchObject({ filePath: 'src/launch.ts', side: 'modified' })
    expect(note?.body).toContain('Suggested by Code Intelligence.')
    expect(note?.body).toContain('workers.start is started exactly once.')
    expect(note?.sentAt).toBeUndefined()

    await press(frame, 'Close failure')
    await showLostAnswer(frame)
    await expect(shown).toContainText('In the review notes')
    await expect(addCheck(frame)).toHaveCount(3)
    await shown.getByText('In the review notes', { exact: true }).scrollIntoViewIfNeeded()
    await capture(page, frame, 'system-explorer-checks')

    // A note on lines that moved would point at other code.
    const launch = join(repository, 'src/launch.ts')
    await writeFile(launch, `// Moved down.\n${await readFile(launch, 'utf8')}`)
    await addCheck(frame, 'Add to review notes: It keeps failing').press('Enter')
    await expect(frame.getByRole('alert')).toContainText('changed after it was indexed')
    expect(await notesOf(page, worktree)).toHaveLength(1)
  } finally {
    await session.dispose(running?.app)
  }
}

test('follows a channel to its handler and its source with the keyboard, one page at a time', async () => {
  test.setTimeout(420_000)
  await withRepository((repository) => explore(test.info(), repository))
})

test('does nothing until the explorer is opened, and then says that its index is old', async () => {
  test.setTimeout(300_000)
  await withRepository((repository) => startWithoutExploring(test.info(), repository))
})

test('explores a folder on a paired host without sending its source', async () => {
  test.setTimeout(300_000)
  await withRepository((repository) => exploreRemoteFolder(test.info(), repository))
})

test('shows what a recovered and a failed run recorded beside the code of their commit only', async () => {
  test.setTimeout(540_000)
  await withRepository((repository) => showRecordedRuns(test.info(), repository))
})

test('goes from a lost answer to the risky launch and keeps a check for it, without running any', async () => {
  test.setTimeout(300_000)
  await withRepository((repository) => examineFailure(test.info(), repository))
})
