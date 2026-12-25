import type {
  ElectronApplication,
  FrameLocator,
  Locator,
  Page,
  TestInfo
} from '@stablyai/playwright-test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { profileDataDirectory } from '../../src/main/plugins/plugin-project-scopes'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import type {} from '../../src/preload/api-types'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../src/shared/quirky-profiles'
import type { FolderWorkspace } from '../../src/shared/folder-workspace-types'
import type { ProjectGroup } from '../../src/shared/project-group-types'
import { quirkyCliResult, runCompiledQuirkyCli } from './helpers/compiled-quirky-cli'
import { buildIssuePilot, prepareEmptyTracker } from './helpers/issue-plugin-build'
import { paintHiddenWindow } from './helpers/hidden-window-paint'
import { clickFileInExplorer } from './helpers/file-explorer'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { captureIssuePanel } from './helpers/issues-pilot'
import { setDeviceProjects } from './helpers/paired-device-grants'
import { launchPairedElectronClient } from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { createSeededTestRepo } from './helpers/seeded-test-repo'
import {
  getActiveWorktreeId,
  switchToWorktree,
  waitForActiveWorktree,
  waitForSessionReady
} from './helpers/store'

const resources = 'quirky.project-resources'
const tracker = 'quirky.issues'
const project = 'project:repo:release-app'
const folderId = '7b0f3c0e-8c5d-4d55-9d0c-0a4d4b9f2f61'
const folder = `folder:${folderId}`
const linkUrl = 'https://example.com/plan?tab=2#risks'
const linkName = 'example.com/plan?tab=2#risks'
const itemUrl = 'https://github.com/acme/app/issues/3'
const itemName = 'acme/app#3'
const present = [resources, tracker].every((key) =>
  existsSync(resolve('plugins', key.slice('quirky.'.length), 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

async function seedProfile(userDataDir: string, base: string, repository: string) {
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
  await mkdir(workspace.folderPath)
  const devPluginPaths = [
    (await buildIssuePilot(base, 'project-resources')).root,
    await prepareEmptyTracker(base, userDataDir)
  ]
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
      settings: { ...profile.settings, pluginSystemEnabled: true, devPluginPaths }
    })
  )
}

async function approve(page: Page) {
  await page.evaluate(
    async (keys) => {
      for (const pluginKey of keys) {
        const plugin = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
        if (!plugin?.consentFingerprint) {
          throw new Error(plugin?.error ?? `Missing ${pluginKey}`)
        }
        await window.api.plugins.consent({
          pluginKey,
          reviewedFingerprint: plugin.consentFingerprint,
          decision: 'approve'
        })
      }
    },
    [resources, tracker]
  )
}

const entrySchema = z.object({
  id: z.string(),
  revision: z.number(),
  source: z.object({ kind: z.string(), url: z.string().optional() }),
  user: z.object({ label: z.string().nullable() })
})

const run = (page: Page, commandId: string, args: Record<string, unknown>): Promise<unknown> =>
  page.evaluate((call) => window.api.plugins.invokeCommand(call), {
    pluginKey: resources,
    commandId,
    args
  })

async function savedIn(page: Page, projectKey: string) {
  const reply = await run(page, 'resources.list', { projectKey })
  return z.object({ value: z.object({ items: z.array(entrySchema) }) }).parse(reply).value.items
}

async function searchPalette(page: Page, query: string): Promise<Locator> {
  await page.evaluate(() => window.__store!.getState().openModal('worktree-palette'))
  const palette = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Jump to...' }) })
  await palette.getByRole('combobox').fill(query)
  return palette
}

async function runFromPalette(page: Page, title: string, action: string) {
  const palette = await searchPalette(page, title)
  await palette.locator(`[data-value="quick-action:${action}"]`).click({ timeout: 30_000 })
}

async function openResources(page: Page): Promise<FrameLocator> {
  await runFromPalette(page, 'Open Project Resources', `plugin-panel:plugin:${resources}/resources`)
  const frame = page.frameLocator('iframe[title="Project Resources"]')
  await expect(frame.locator('#scope option')).toHaveCount(2, { timeout: 30_000 })
  await settled(frame)
  return frame
}

const settled = (frame: FrameLocator) =>
  expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')

/** Native pointer coordinates in hidden Electron can miss a sandboxed frame. */
async function press(frame: FrameLocator, name: string) {
  const button = frame.getByRole('button', { name, exact: true })
  await expect(button).toBeEnabled()
  await button.dispatchEvent('click')
}

/** A hidden window's frame drops real input until it has painted. */
async function acceptInput(page: Page, target: Locator) {
  await paintHiddenWindow(page)
  await expect
    .poll(async () => {
      await target.hover()
      return target.evaluate((element) => element.matches(':hover'))
    })
    .toBe(true)
}

/** A hidden window's frame can hold the keyboard while its document has no window focus. */
const expectKeyboardOn = (target: Locator) =>
  expect.poll(() => target.evaluate((element) => element === document.activeElement)).toBe(true)

async function showScope(frame: FrameLocator, key: string) {
  await frame.getByLabel('Project or folder').selectOption(key)
  await settled(frame)
}

async function save(frame: FrameLocator, url: string, feedback: string) {
  await frame.getByLabel('Web address').fill(url)
  await press(frame, 'Save')
  await expect(frame.locator('#feedback')).toHaveText(feedback)
}

async function saveBothTwice(frame: FrameLocator) {
  await save(frame, linkUrl, 'Saved.')
  await save(frame, linkUrl, `Already saved as “${linkName}”.`)
  await save(frame, itemUrl, 'Saved.')
  await save(frame, `${itemUrl}/`, `Already saved as “${itemName}”.`)
  await expect(frame.locator('#resources a')).toHaveText([itemName, linkName])
}

async function capture(page: Page, frame: FrameLocator, name: string) {
  const cdp = await page.context().newCDPSession(page)
  try {
    await captureIssuePanel(page, cdp, name, frame)
  } finally {
    await cdp.detach()
  }
}

const hostGrants = {
  QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
    [resources]: [project, folder],
    [tracker]: [project]
  })
}
const resourcesSession = (testInfo: TestInfo) => createRestartSession(testInfo, hostGrants)

async function exercise(testInfo: TestInfo, base: string, repository: string) {
  const session = resourcesSession(testInfo)
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    await seedProfile(session.userDataDir, base, repository)
    running = await session.launch()
    let { page } = running
    await waitForSessionReady(page)
    const worktree = `id:${await waitForActiveWorktree(page)}`
    await approve(page)

    let frame = await openResources(page)
    for (const key of [folder, project]) {
      await showScope(frame, key)
      await expect(frame.locator('#feedback')).toContainText('Nothing saved yet.')
      await saveBothTwice(frame)
    }
    await capture(page, frame, 'project-resources-list')

    await press(frame, `Rename ${linkName}`)
    const name = frame.getByLabel('Name', { exact: true })
    await name.fill('Release plan')
    const link = (await savedIn(page, project)).find(({ source }) => source.kind === 'link')
    expect(link).toBeDefined()
    await page.evaluate(
      ({ pluginKey, args }) =>
        window.api.plugins.invokeCommand({ pluginKey, commandId: 'resources.rename', args }),
      {
        pluginKey: resources,
        args: {
          projectKey: project,
          operationId: 'another-window',
          id: link?.id,
          expectedRevision: link?.revision,
          label: 'Plan from another window'
        }
      }
    )
    const saveName = frame.locator('#resources').getByRole('button', { name: 'Save', exact: true })
    await saveName.dispatchEvent('click')
    await expect(frame.getByRole('alert')).toContainText('Plan from another window')
    await expect(name).toHaveValue('Release plan')
    await capture(page, frame, 'project-resources-conflict')
    await saveName.dispatchEvent('click')
    await expect(frame.locator('#resources a')).toHaveText([itemName, 'Release plan'])

    await quirkyCliResult(session.userDataDir, [
      'reference',
      'add',
      itemUrl,
      '--worktree',
      worktree
    ])
    const issue = (action: string, input: object) =>
      runCompiledQuirkyCli(session.userDataDir, [
        'plugin',
        'call',
        tracker,
        action,
        '--project',
        project,
        '--input',
        JSON.stringify(input),
        '--json'
      ])
    const filed = await issue('create', { kind: 'bug', title: 'Plan is out of date' })
    expect(filed.json, filed.stderr).toMatchObject({ ok: true })
    const before = {
      project: await savedIn(page, project),
      folder: await savedIn(page, folder)
    }

    await session.close(running.app)
    running = undefined
    running = await session.launch()
    page = running.page
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    frame = await openResources(page)
    await showScope(frame, project)
    await expect(frame.locator('#resources a')).toHaveText([itemName, 'Release plan'])
    await showScope(frame, folder)
    await expect(frame.locator('#resources a')).toHaveText([itemName, linkName])
    expect({
      project: await savedIn(page, project),
      folder: await savedIn(page, folder)
    }).toEqual(before)

    const outside = async () => ({
      references: await quirkyCliResult(session.userDataDir, [
        'reference',
        'list',
        '--worktree',
        worktree
      ]),
      issues: (await issue('list', { text: 'Plan is out of date' })).json,
      source: await readFile(join(repository, 'src', 'index.ts'), 'utf8')
    })
    const enabled = await outside()
    expect(JSON.stringify(enabled.references)).toContain(itemUrl)
    expect(JSON.stringify(enabled.issues)).toContain('Plan is out of date')
    const setEnabled = (value: boolean) =>
      page.evaluate(
        ({ pluginKey, enabled }) => window.api.plugins.setEnabled({ pluginKey, enabled }),
        { pluginKey: resources, enabled: value }
      )
    await setEnabled(false)
    await expect(page.locator('iframe[title="Project Resources"]')).toHaveCount(0)
    await expect(savedIn(page, project)).rejects.toThrow()
    expect(await outside()).toEqual(enabled)

    await setEnabled(true)
    await expect(async () => {
      expect(await savedIn(page, project)).toEqual(before.project)
    }).toPass({ timeout: 30_000 })
  } finally {
    await session.dispose(running?.app)
  }
}

const markup = '<img src=x onerror="document.title=1">\n[go](javascript:alert(1))'
const markupName = '<img src=x onerror="document.title=1">'

/** Everything here is done with the keyboard, apart from one drag. */
async function curate(testInfo: TestInfo, base: string, repository: string) {
  const session = resourcesSession(testInfo)
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    await seedProfile(session.userDataDir, base, repository)
    running = await session.launch()
    let { page } = running
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    await approve(page)
    let frame = await openResources(page)
    await showScope(frame, project)
    await acceptInput(page, frame.locator('#refresh'))
    const feedback = frame.locator('#feedback')
    const rows = () => frame.locator('#resources > li')
    const activate = (name: string) =>
      frame.getByRole('button', { name, exact: true }).press('Enter')
    const createCollection = async (name: string) => {
      await activate('New collection')
      const field = frame.getByLabel('Collection name')
      await expectKeyboardOn(field)
      await field.fill(name)
      await field.press('Enter')
      await expect(feedback).toHaveText('Collection created.')
    }
    const showCollection = async (label: string) => {
      await frame.getByLabel('Collection', { exact: true }).selectOption({ label })
      await settled(frame)
    }

    await createCollection('CI cost')
    await frame.getByLabel('Web address').fill(linkUrl)
    await frame.getByLabel('Why it matters here').fill('Where the minutes go')
    await frame.getByLabel('Why it matters here').press('Enter')
    await expect(feedback).toHaveText('Added to “CI cost”.')
    await activate('Text snippet')
    await frame.getByLabel('Text to keep and copy').fill(markup)
    await frame.getByLabel('Why it matters here').fill('Paste this in the report')
    await frame.getByLabel('Why it matters here').press('Enter')
    await expect(rows()).toHaveCount(2)
    await expect(frame.locator('.snippet')).toHaveText(markup)
    await expect(frame.locator('#resources img')).toHaveCount(0)

    await createCollection('Onboarding')
    await activate('Add saved resources')
    await frame.getByLabel(linkName, { exact: true }).press('Space')
    await frame.getByLabel('Why they matter here').fill('Read this first')
    await activate('Add selected')
    await expect(feedback).toHaveText('Added 1 to “Onboarding”.')
    await activate(`Shared note for ${linkName}`)
    await frame.getByLabel('What it is').fill('The July baseline')
    await frame.getByLabel('Version or commit it describes').fill('abc123')
    await frame.getByLabel('Version or commit it describes').press('Enter')
    await expect(feedback).toHaveText('Shared note saved.')
    await expect(rows()).toContainText(['Read this first'])
    await expect(rows()).toContainText(['Also in CI cost'])
    await capture(page, frame, 'project-resources-collection')

    await activate('CI cost')
    await settled(frame)
    await expect(rows().first()).toContainText('Where the minutes go')
    await expect(rows().first()).toContainText('The July baseline')
    await expect(rows().first()).not.toContainText('Read this first')
    await activate(`Move ${markupName} up`)
    await expect(feedback).toHaveText('Moved.')
    await expect(rows().first()).toContainText(markupName)
    await expectKeyboardOn(
      frame.getByRole('button', { name: `Move ${markupName} down`, exact: true })
    )

    const grip = rows().first().locator('.grip')
    await acceptInput(page, grip)
    const below = rows().nth(1)
    const size = await below.boundingBox()
    await grip.dragTo(below, { targetPosition: { x: 40, y: (size?.height ?? 8) - 4 } })
    await expect(rows().first()).toContainText(linkName)
    await expect(feedback).toHaveText('Moved.')

    await session.close(running.app)
    running = undefined
    running = await session.launch()
    page = running.page
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    frame = await openResources(page)
    await acceptInput(page, frame.locator('#refresh'))
    await showScope(frame, folder)
    await expect(frame.getByLabel('Collection', { exact: true }).locator('option')).toHaveText([
      'All resources'
    ])
    await showScope(frame, project)
    await showCollection('Onboarding (1)')
    await expect(rows()).toContainText(['Read this first'])
    await expect(rows()).toContainText(['The July baseline'])
    await showCollection('CI cost (2)')
    await expect(rows()).toContainText(['Where the minutes go', 'Paste this in the report'])
    await expect(rows().first()).toContainText('The July baseline')

    await activate(`Remove ${linkName} from this collection`)
    await expect(frame.locator('.question')).toContainText('It stays in Onboarding.')
    await capture(page, frame, 'project-resources-removal')
    await frame
      .locator('#resources')
      .getByRole('button', { name: 'Remove', exact: true })
      .press('Enter')
    await expect(frame.locator('#feedback')).toHaveText('Removed from this collection.')
    await expect(rows()).toHaveCount(1)
    await showCollection('Onboarding (1)')
    await expect(rows()).toContainText(['Read this first'])
    await expect(rows()).toContainText(['The July baseline'])
    expect((await savedIn(page, project)).map(({ source }) => source.kind)).toEqual([
      'snippet',
      'link'
    ])
  } finally {
    await session.dispose(running?.app)
  }
}

/** Answers the native file chooser, because a hidden window must never show one. */
const choosePath = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen], bookmarks: [] })
  }, path)

/** Records what Finder would show instead of opening it. */
const recordFinder = (app: ElectronApplication) =>
  app.evaluateHandle(({ shell }) => {
    const shown: string[] = []
    shell.showItemInFolder = (path) => {
      shown.push(path)
    }
    return shown
  })

async function siblingCheckout(page: Page, main: string): Promise<string> {
  let sibling: string | undefined
  await expect
    .poll(async () => {
      sibling = await page.evaluate(async (mainId) => {
        const store = window.__store!
        // Checkouts made outside Quirky's workspace root are hidden by default.
        await store.getState().updateRepo('release-app', { externalWorktreeVisibility: 'show' })
        await store.getState().fetchWorktrees('release-app')
        return store.getState().worktreesByRepo['release-app']?.find(({ id }) => id !== mainId)?.id
      }, main)
      return sibling
    })
    .toBeTruthy()
  return sibling!
}

const planText = (second: string) => `one\n${second}\nthree\nfour\n`

/** Selects two whole lines in the editor, then runs the plugin's command on them. */
async function saveSecondAndThirdLine(page: Page, path: string) {
  expect(await clickFileInExplorer(page, [path])).toBe(path)
  const editor = page
    .locator('.monaco-editor:visible')
    .first()
    .getByRole('textbox', { name: 'Editor content' })
  await editor.focus({ timeout: 30_000 })
  await expect(async () => {
    for (const key of ['PageUp', 'Home', 'ArrowDown', 'Shift+ArrowDown', 'Shift+ArrowDown']) {
      await editor.press(key)
    }
    expect(await page.evaluate(() => window.__monacoEditorE2E?.snapshot().selection)).toMatchObject(
      { selectionStartLineNumber: 2, positionLineNumber: 4, positionColumn: 1 }
    )
  }).toPass({ timeout: 30_000 })
  await runFromPalette(
    page,
    'Save file or selection to Project Resources',
    `plugin:${resources}/file.save`
  )
}

/** Saves lines, a folder, a plain folder's file and an outside file, then opens and repairs them. */
async function keepFiles(testInfo: TestInfo, base: string, repository: string) {
  const session = resourcesSession(testInfo)
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  const outside = join(await realpath(base), 'brief.txt')
  const plan = join(repository, 'src', 'plan.ts')
  await writeFile(outside, 'outside the project')
  await writeFile(plan, planText('two'))
  await writeFile(join(repository, 'src', 'local.env'), planText('two'))
  try {
    await seedProfile(session.userDataDir, base, repository)
    const notes = join(await realpath(session.userDataDir), 'release-desk', 'notes.md')
    await writeFile(notes, 'plain folder')
    running = await session.launch()
    const { app, page } = running
    await waitForSessionReady(page)
    const main = await waitForActiveWorktree(page)
    const sibling = await siblingCheckout(page, main)
    await approve(page)
    const finder = await recordFinder(app)
    const browserWindow = await app.browserWindow(page)
    // A throttled hidden window paints too rarely for the editor to scroll to a line.
    await browserWindow.evaluate((window) => window.webContents.setBackgroundThrottling(false))

    await saveSecondAndThirdLine(page, 'src/plan.ts')

    let frame = page.frameLocator('iframe[title="Project Resources"]')
    const feedback = () => frame.locator('#feedback')
    const row = (name: string) => frame.locator('#resources > li').filter({ hasText: name })
    const chosen = () => frame.locator('#chosen')
    const mode = () => frame.getByLabel('Where to look for it')
    await expect(chosen()).toHaveText('src/plan.ts', { timeout: 30_000 })
    await expect(frame.getByLabel('Only lines 2 to 3')).toBeChecked()
    await mode().selectOption('exact')
    await capture(page, frame, 'project-resources-file-choice')
    await press(frame, 'Save')
    await expect(feedback()).toHaveText('Saved.')
    await expect(row('src/plan.ts:2-3')).toContainText('File in one checkout')

    await choosePath(app, join(repository, 'src'))
    await press(frame, 'Choose folder')
    await expect(chosen()).toHaveText('src')
    await mode().selectOption('any')
    await press(frame, 'Save')
    await expect(row('Folder in any checkout')).toContainText('More than one checkout has this.')

    await choosePath(app, outside)
    await press(frame, 'Choose file')
    await expect(chosen()).toHaveText('brief.txt')
    await expect(mode()).toBeHidden()
    await press(frame, 'Save')
    await press(frame, 'Show brief.txt in Finder')
    await expect.poll(() => finder.jsonValue()).toEqual([outside])

    await writeFile(plan, planText('changed'))
    await press(frame, 'Refresh')
    await expect(row('src/plan.ts:2-3')).toContainText('These lines changed')
    await capture(page, frame, 'project-resources-file-states')
    await press(frame, 'Use the current lines: src/plan.ts:2-3')
    await expect(feedback()).toHaveText('Updated.')
    await expect(row('src/plan.ts:2-3')).not.toContainText('These lines changed')

    await showScope(frame, folder)
    await press(frame, 'File or folder')
    await choosePath(app, notes)
    await press(frame, 'Choose file')
    await expect(chosen()).toHaveText('notes.md')
    await expect(mode()).toBeHidden()
    await press(frame, 'Save')
    await expect(row('notes.md')).toBeVisible()
    await showScope(frame, project)

    await frame
      .getByLabel('Checkout to open src from')
      .selectOption({ value: `worktree:${sibling}` })
    await press(frame, 'Open src')
    await expect.poll(() => getActiveWorktreeId(page)).toBe(sibling)
    await expect
      .poll(() => page.evaluate(() => window.__store!.getState().rightSidebarTab))
      .toBe('explorer')

    await switchToWorktree(page, main)
    frame = await openResources(page)
    await showScope(frame, project)
    await press(frame, 'Open src/plan.ts:2-3')
    await expect
      .poll(() =>
        page.evaluate(() => {
          const { activeFileId, activeTabType, openFiles, editorCursorLine } =
            window.__store!.getState()
          const file = openFiles.find(({ id }) => id === activeFileId)
          return {
            activeTabType,
            path: file?.relativePath,
            worktree: file?.worktreeId,
            line: file && editorCursorLine[file.id]
          }
        })
      )
      .toEqual({ activeTabType: 'editor', path: 'src/plan.ts', worktree: main, line: 2 })

    await rm(plan)
    frame = await openResources(page)
    await showScope(frame, project)
    await expect(row('src/plan.ts:2-3')).toContainText("This isn't there any more.")
    await expect(
      frame.getByRole('button', { name: 'Choose again: src/plan.ts:2-3', exact: true })
    ).toBeVisible()
    await capture(page, frame, 'project-resources-file-missing')

    await saveSecondAndThirdLine(page, 'src/local.env')
    frame = page.frameLocator('iframe[title="Project Resources"]')
    await expect(feedback()).toContainText('This file may hold secrets', { timeout: 30_000 })
    await capture(page, frame, 'project-resources-secret-lines')
  } finally {
    await session.dispose(running?.app)
  }
}

const savedRows = (palette: Locator) =>
  palette.locator(`[data-value^="plugin-search:"][data-value*=":${resources}:"]`)

/** Finds one link that two projects saved, then follows it after a restart until it is removed. */
async function findAndFollow(testInfo: TestInfo, base: string, repository: string) {
  const session = resourcesSession(testInfo)
  let running: Awaited<ReturnType<typeof session.launch>> | undefined
  try {
    await seedProfile(session.userDataDir, base, repository)
    running = await session.launch()
    let { page } = running
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    await approve(page)
    let frame = await openResources(page)
    await showScope(frame, folder)
    await save(frame, linkUrl, 'Saved.')
    await showScope(frame, project)
    await press(frame, 'New collection')
    await frame.getByLabel('Collection name').fill('CI cost')
    await frame.getByLabel('Collection name').press('Enter')
    await expect(frame.locator('#feedback')).toHaveText('Collection created.')
    await frame.getByLabel('Why it matters here').fill('Where the minutes go')
    await save(frame, linkUrl, 'Added to “CI cost”.')
    await showScope(frame, folder)

    const box = frame.locator('#query')
    await box.fill(linkName)
    await expect(frame.locator('#results > li')).toHaveCount(2)
    await expect(frame.locator('#results')).toContainText('Release desk')
    await expect(frame.locator('#results')).toContainText('Release app')
    await capture(page, frame, 'project-resources-search')
    await box.fill('')
    await expect(frame.locator('#results')).toBeHidden()

    let found = savedRows(await searchPalette(page, 'minutes go'))
    await expect(found).toHaveCount(1, { timeout: 30_000 })
    await expect(found).toContainText('Release app')
    await expect(found).toContainText('In “CI cost”: Where the minutes go')
    await capture(page, frame, 'project-resources-palette')
    await found.click()
    await expect(frame.locator('#only')).toBeVisible()
    await expect(frame.locator('#resources a')).toHaveText([linkName])
    await expect(frame.locator('#scope')).toHaveValue(project)

    const usedIn = async () =>
      z
        .object({
          value: z.object({
            total: z.number(),
            items: z.array(
              z.object({ uses: z.array(z.object({ route: z.string(), id: z.string() })) })
            )
          })
        })
        .parse(await run(page, 'resources.search', { query: 'minutes go' })).value
    const [use] = (await usedIn()).items[0].uses

    await session.close(running.app)
    running = undefined
    running = await session.launch()
    page = running.page
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    found = savedRows(await searchPalette(page, use.route))
    await expect(found).toHaveCount(1, { timeout: 30_000 })
    await found.click()
    frame = page.frameLocator('iframe[title="Project Resources"]')
    await expect(frame.locator('#only')).toBeVisible({ timeout: 30_000 })
    await expect(frame.locator('#collection')).toHaveValue(use.id)
    await expect(frame.locator('#resources > li')).toContainText(['Where the minutes go'])

    const [collection] = z
      .object({ value: z.object({ items: z.array(z.object({ revision: z.number() })) }) })
      .parse(await run(page, 'collections.list', { projectKey: project })).value.items
    expect(
      await run(page, 'collections.delete', {
        projectKey: project,
        operationId: 'delete-followed',
        id: use.id,
        expectedRevision: collection.revision
      })
    ).toMatchObject({ ok: true })
    await frame.locator('#query').fill(use.route)
    await expect(frame.locator('#feedback')).toHaveText('0 of 0 results')
    expect((await usedIn()).total).toBe(0)
  } finally {
    await session.dispose(running?.app)
  }
}

const savedPlan = 'Read before changing CI'

/** Leaves what an older version saved, in both the project and the folder. */
async function seedOlderStore(userDataDir: string) {
  const directory = profileDataDirectory(
    getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, userDataDir),
    resources
  )
  await mkdir(directory, { recursive: true })
  const saved = await readFile(
    resolve('plugins/project-resources/src/fixtures/store-v3.sql'),
    'utf8'
  )
  const db = new DatabaseSync(join(directory, 'project-resources.db'))
  try {
    db.exec(saved.replaceAll("'project:app'", `'${folder}'`))
    db.exec(
      saved
        .split('\n')
        .filter((line) => line.startsWith('INSERT INTO'))
        .join('\n')
        .replaceAll("'project:app'", `'${project}'`)
    )
  } finally {
    db.close()
  }
}

async function findOnPairedHost(testInfo: TestInfo, base: string, repository: string) {
  const host = await launchHeadlessPairedRuntimeHost({
    pairingScope: 'runtime',
    extraEnv: hostGrants,
    prepareProfile: async (directory) => {
      await seedProfile(directory, base, repository)
      await seedOlderStore(directory)
    }
  })
  try {
    const { result } =
      await host.client.call<{ pluginKey: string; consentFingerprint: string | null }[]>(
        'plugins.list'
      )
    const reviewedFingerprint = result.find((p) => p.pluginKey === resources)?.consentFingerprint
    expect(reviewedFingerprint).toBeTruthy()
    await host.client.call('plugins.consent', {
      pluginKey: resources,
      reviewedFingerprint,
      decision: 'approve'
    })
    await host.client.call('terminal.create', {
      worktree: `path:${repository}`,
      title: 'Release workspace'
    })
    const client = await launchPairedElectronClient(
      host.offer,
      testInfo,
      'paired Project Resources'
    )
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
      await setDeviceProjects(host, resources, [folder])

      const found = savedRows(await searchPalette(page, savedPlan))
      await expect(found).toHaveCount(1, { timeout: 30_000 })
      await expect(found).toContainText('Release desk')
      await expect(found).toContainText('In Costs')
      await found.click()
      const frame = page.frameLocator('iframe[title="Project Resources"]')
      await expect(frame.locator('#only')).toBeVisible({ timeout: 30_000 })
      await expect(frame.locator('#resources > li')).toHaveCount(1)
      await expect(frame.locator('#resources > li')).toContainText(savedPlan)
      await searchPalette(page, savedPlan)
      await expect(found).toHaveCount(1, { timeout: 30_000 })
      await capture(page, frame, 'project-resources-paired-palette')
      await page.keyboard.press('Escape')

      await setDeviceProjects(host, resources, [])
      await frame.locator('#query').fill(savedPlan)
      await expect(frame.locator('#feedback')).toHaveText('0 of 0 results')
      // The project picker keeps names it already showed until the panel reads its projects again.
      await press(frame, 'Refresh')
      await expect(frame.locator('#feedback')).toHaveAttribute('role', 'alert')
      await expect(frame.locator('main')).not.toContainText('Release desk')
      await expect(frame.locator('main')).not.toContainText(savedPlan)
    } finally {
      await client.dispose()
    }
  } finally {
    await host.dispose()
  }
}

async function withRepository(run: (base: string, repository: string) => Promise<void>) {
  const base = await mkdtemp(join(tmpdir(), 'project-resources-'))
  const repository = createSeededTestRepo({ publishPath: false })
  try {
    await run(base, repository)
  } finally {
    await rm(repository, { recursive: true, force: true })
    await rm(base, { recursive: true, force: true })
  }
}

test('keeps saved resources per project and folder across a restart, a conflict and a disabled plugin', async () => {
  test.setTimeout(300_000)
  await withRepository((base, repository) => exercise(test.info(), base, repository))
})

test('explains one link in two collections with the keyboard and keeps both after a restart', async () => {
  test.setTimeout(300_000)
  await withRepository((base, repository) => curate(test.info(), base, repository))
})

test('keeps lines, folders and outside files, and opens or repairs them on their host', async () => {
  test.setTimeout(300_000)
  await withRepository((base, repository) => keepFiles(test.info(), base, repository))
})

test('finds a saved link from the palette and follows it after a restart until it is removed', async () => {
  test.setTimeout(300_000)
  await withRepository((base, repository) => findAndFollow(test.info(), base, repository))
})

test('finds what a paired host saved, only in the projects this device can read', async () => {
  test.setTimeout(300_000)
  await withRepository((base, repository) => findOnPairedHost(test.info(), base, repository))
})
