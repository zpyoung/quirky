import type { ElectronApplication, Page, TestInfo } from '@stablyai/playwright-test'
import type { BaseWindow, MessageBoxOptions } from 'electron'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ISSUE_WORKFLOWS_RUNTIME_CAPABILITY } from '../../src/shared/issues/workflows/workflow-capability'
import { LOCAL_MODULE_SCHEME } from '../../src/shared/local-modules/artifacts'
import {
  LOCAL_MODULES_CHANNELS,
  type LocalModuleResult,
  type LocalModuleWindowStatus
} from '../../src/shared/local-modules/control'
import type { RuntimeWorktreePsSummary } from '../../src/shared/runtime-worktree-contracts'
import {
  addLocalModulesProjects,
  createLocalModulesFolder,
  replaceLocalModuleSource,
  type LocalModulesFolder
} from './helpers/local-modules-project'
import {
  createLocalModulesProductDriver,
  stubLocalModuleApproval,
  type LocalModulesProductDriver
} from './helpers/local-modules-product-driver'
import { waitForRichMarkdownEditor } from './helpers/markdown-editor-fixture'
import {
  launchPackagedServeHost,
  packagedExecutable as olderExecutable,
  runPackagedQuirkyCli
} from './helpers/packaged-old-quirky'
import {
  createDesktopMobilePairingOffer,
  createRuntimeDesktopPairingOffer,
  launchPairedWebClient
} from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { expect, test } from './helpers/quirky-app'
import { worktreeRow, worktreeRowSurface } from './worktree-row-locators'

const DIRECTORY = 'src/renderer/src/components/right-sidebar/'
const TOOLBAR = `${DIRECTORY}FileExplorerToolbar.tsx`
const HELPER = `${DIRECTORY}folder-label.ts`
const BARREL = `${DIRECTORY}folder-labels/index.ts`
const LINKED_STYLE = `${DIRECTORY}folder-label.css`
const SHARED_STYLE = 'src/renderer/src/assets/rich-markdown-editor.css'
const WORKER = 'src/main/local-modules/font-list.worker.ts'
const PROJECT = 'Local notes folder'
const OLDER_PROJECT = 'Released server files'
const OLDER_SERVER = 'Released server'
const NOTES = 'notes.md'
const NOTE_TEXT = 'A note in the ordinary folder.'
const STYLE_PROPERTY = '--quirky-local-proof-window'
const LINKED_PROPERTY = '--quirky-local-proof-folder'
const TIMEOUT = 30_000
const executable = process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE

type Entry = NonNullable<LocalModuleWindowStatus['entry']>

if (process.env.QUIRKY_LAB_REPORT_DIR !== undefined && !executable) {
  throw new Error('Local modules qualification requires QUIRKY_E2E_PACKAGED_EXECUTABLE')
}
test.skip(!executable, 'requires a packaged Quirky executable')

function bindingId(result: LocalModuleResult): string {
  if (!result.bindingId || result.status.error) {
    throw new Error(`Expected an accepted source binding: ${JSON.stringify(result)}`)
  }
  return result.bindingId
}

async function expectPackagedEntry(app: ElectronApplication, page: Page, name: string) {
  const { packaged, appPath } = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    appPath: app.getAppPath()
  }))
  expect(packaged).toBe(true)
  expect(appPath).toMatch(/\/Contents\/Resources\/app\.asar$/)
  const url = pathToFileURL(join(appPath, 'out', 'renderer', name)).href
  await expect(page).toHaveURL(url, { timeout: TIMEOUT })
  return url
}

async function expectHidden(app: ElectronApplication): Promise<void> {
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused())
    )
  ).toBe(true)
}

async function activateWorkspace(page: Page, id: string): Promise<void> {
  await worktreeRowSurface(page, id).click({ timeout: TIMEOUT })
  await expect(worktreeRow(page, id)).toHaveAttribute('aria-current', 'page', { timeout: TIMEOUT })
}

async function addNotesFolder(page: Page, folder: LocalModulesFolder): Promise<string> {
  await folder.write(NOTES, `${NOTE_TEXT}\n`)
  const [id] = await addLocalModulesProjects(page, [
    {
      path: folder.root,
      displayName: PROJECT,
      kind: 'folder'
    }
  ])
  if (!id) {
    throw new Error('The note folder was not registered as a workspace')
  }
  await activateWorkspace(page, id)
  return id
}

function fileRow(page: Page, name: string) {
  return page.locator('[data-file-explorer-row]').filter({ hasText: name })
}

function toolbarTitle(page: Page) {
  return page.locator('[data-explorer-toolbar] > span[title]')
}

async function openExplorer(page: Page, surface: 'desktop' | 'web' = 'desktop'): Promise<void> {
  const title = toolbarTitle(page)
  if (await title.isVisible()) {
    return
  }
  if (surface === 'desktop') {
    const files = page
      .getByRole('navigation', { name: 'Right stripe', exact: true })
      .getByRole('button', { name: 'Files', exact: true })
    // The button toggles the dock slot. Do not close it if its contents are still mounting.
    if ((await files.getAttribute('aria-pressed', { timeout: TIMEOUT })) !== 'true') {
      await files.click({ timeout: TIMEOUT })
    }
    await expect(files).toHaveAttribute('aria-pressed', 'true', { timeout: TIMEOUT })
  } else {
    // The paired web renderer still uses the right sidebar, not desktop's tool stripe.
    const explorerName = /^Explorer(?:\s|\(|$)/
    const explorer = page.getByRole('button', { name: explorerName })
    const overflow = page.getByRole('button', { name: /^More sidebar tabs/ })
    if (!(await explorer.isVisible()) && !(await overflow.isVisible())) {
      await page.getByRole('button', { name: 'Toggle right sidebar', exact: true }).click({
        timeout: TIMEOUT
      })
    }
    await expect(title.or(explorer).or(overflow).filter({ visible: true }).first()).toBeVisible({
      timeout: TIMEOUT
    })
    if (!(await title.isVisible())) {
      if (await explorer.isVisible()) {
        await explorer.click({ timeout: TIMEOUT })
      } else {
        await overflow.click({ timeout: TIMEOUT })
        await page.getByRole('menuitem', { name: explorerName }).click({ timeout: TIMEOUT })
      }
    }
  }
  await expect(title, `the ${surface} file explorer toolbar should be rendered`).toBeVisible({
    timeout: TIMEOUT
  })
}

function noteRow(page: Page) {
  return fileRow(page, NOTES).filter({ has: page.getByText(NOTES, { exact: true }) })
}

async function expectNotesEditor(page: Page, text: string) {
  const editor = await waitForRichMarkdownEditor(page)
  await expect(page.locator('.editor-header-path-file')).toHaveText(NOTES, { timeout: TIMEOUT })
  await expect(editor).toContainText(text, { timeout: TIMEOUT })
  return editor
}

async function openLocalDashboard(app: ElectronApplication, main: Page) {
  // The product's dashboard IPC does nothing until this opt-in is persisted.
  await main.evaluate(() => window.api.settings.set({ experimentalAgentDashboardPopout: true }))
  expect(
    await main.evaluate(
      async () => (await window.api.settings.get()).experimentalAgentDashboardPopout
    ),
    'the experimental Dashboard popout must be enabled before requesting its window'
  ).toBe(true)
  const [page] = await Promise.all([
    app.waitForEvent('window', { timeout: TIMEOUT }),
    main.evaluate(() => window.api.dashboard.openPopout())
  ])
  const url = await expectPackagedEntry(app, page, 'local-popout.html')
  await expect(page.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible({
    timeout: TIMEOUT
  })
  return { page, url }
}

function titleEdit(folder: LocalModulesFolder, expression: string): string {
  // Keep the original title attribute; the child is the text users see.
  return replaceLocalModuleSource(
    folder.source(TOOLBAR),
    '\n        {repoName}\n',
    `\n        {${expression}}\n`
  )
}

function rootStyle(page: Page) {
  return page.locator('html')
}

function editSharedStyle(source: LocalModulesFolder, value: string) {
  return source.write(
    SHARED_STYLE,
    `${source.source(SHARED_STYLE)}\n.native-shell { ${STYLE_PROPERTY}: ${value}; }\n`
  )
}

async function expectConvergence(
  driver: LocalModulesProductDriver,
  entries: Entry[]
): Promise<void> {
  await expect
    .poll(
      async () => {
        const { revision, windows } = await driver.status()
        return windows
          .map((window) => ({
            entry: window.entry,
            current: window.activeRevision === revision && window.error === undefined
          }))
          .sort((a, b) => (a.entry ?? '').localeCompare(b.entry ?? ''))
      },
      { timeout: TIMEOUT }
    )
    .toEqual(
      entries
        .map((entry) => ({ entry, current: true }))
        .sort((a, b) => a.entry.localeCompare(b.entry))
    )
}

async function screenshot(page: Page, info: TestInfo, name: string): Promise<void> {
  const path = info.outputPath(`${name}.png`)
  await page.screenshot({ path, animations: 'disabled' })
  await info.attach(name, { path, contentType: 'image/png' })
}

async function workerReplacement(
  page: Page,
  driver: LocalModulesProductDriver,
  source: LocalModulesFolder
): Promise<void> {
  const listFonts = () => page.evaluate(() => window.api.settings.listFonts())
  const installed = await listFonts()
  expect(
    installed.length,
    'the installed endpoint must provide the system list or its stock fallback'
  ).toBeGreaterThan(0)
  const fontA = 'Quirky local fonts A'
  const fontB = 'Quirky local fonts B'
  const started = join(source.root, 'font-request-started')
  const release = join(source.root, 'font-request-release')
  const original = replaceLocalModuleSource(
    source.source(WORKER),
    'export function run(',
    'function installed('
  )
  await source.write(
    WORKER,
    `${original}
export async function run(values: string[]): Promise<string[]> {
  const fs = process.getBuiltinModule('node:fs')
  const timers = process.getBuiltinModule('node:timers/promises')
  fs.writeFileSync(${JSON.stringify(started)}, 'started')
  while (!fs.existsSync(${JSON.stringify(release)})) {
    await timers.setTimeout(20)
  }
  return [...installed(values), ${JSON.stringify(fontA)}]
}
`
  )
  const attached = await driver.cli(['attach', WORKER], source.root)
  const id = bindingId(attached)
  const firstRevision = attached.status.bindings.find(
    (binding) => binding.id === id
  )?.activeRevision
  if (firstRevision === undefined) {
    throw new Error('The initial font worker was not active after attach')
  }

  let completed = false
  const originalRequest = listFonts().finally(() => {
    completed = true
  })
  void originalRequest.catch(() => undefined)
  try {
    await expect
      .poll(
        async () => {
          try {
            return (await stat(started)).isFile()
          } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
              return false
            }
            throw error
          }
        },
        { timeout: TIMEOUT, message: 'worker A should start the original font request' }
      )
      .toBe(true)
    await source.write(
      WORKER,
      `${original}
export function run(values: string[]): string[] {
  return [...installed(values), ${JSON.stringify(fontB)}]
}
`
    )
    await expect
      .poll(
        async () =>
          (await driver.status()).bindings.find((binding) => binding.id === id)?.activeRevision ??
          -1,
        { timeout: TIMEOUT, message: 'saving the worker should activate generation B' }
      )
      .toBeGreaterThan(firstRevision)
    expect(await listFonts()).toEqual([...installed, fontB])
    expect(completed, 'routing to B must not replay, cancel, or wait on the old request').toBe(
      false
    )
  } finally {
    await writeFile(release, 'release')
    await originalRequest.catch(() => undefined)
  }
  expect(await originalRequest).toEqual([...installed, fontA])
  await driver.cli(['detach', id])
  expect(await listFonts()).toEqual(installed)
}

async function expectPairedWebIsStock(page: Page): Promise<void> {
  await expect(toolbarTitle(page)).toHaveText(PROJECT)
  await expect(toolbarTitle(page)).toHaveCSS('z-index', 'auto')
  await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, '')
  expect(
    await page.evaluate(
      (scheme) => ({
        runtime: Reflect.has(globalThis, '__quirkyLocalModules'),
        bridge: Boolean(window.api.localModules),
        artifacts: performance
          .getEntriesByType('resource')
          .map((resource) => resource.name)
          .filter((url) => url.startsWith(`${scheme}:`) || url.includes('/local-assets/'))
      }),
      LOCAL_MODULE_SCHEME
    )
  ).toEqual({ runtime: false, bridge: false, artifacts: [] })
}

test.describe('packaged local modules', () => {
  test.use({ quirkyAppExtraArgs: ['--local-modules'] })

  test('drains a live font request while the replacement worker serves new requests', async ({
    electronApp,
    registerPostElectronShutdownCleanup
  }) => {
    test.setTimeout(120_000)
    const page = await electronApp.firstWindow({ timeout: TIMEOUT })
    await expectPackagedEntry(electronApp, page, 'local-index.html')
    await page.waitForLoadState('domcontentloaded')
    const driver = await createLocalModulesProductDriver(electronApp, page)
    await expectConvergence(driver, ['index'])
    const document = await page.evaluate(() => performance.timeOrigin)
    const source = await createLocalModulesFolder([WORKER])
    registerPostElectronShutdownCleanup(source.dispose)
    const restoreApproval = await stubLocalModuleApproval(electronApp)
    try {
      await test.step('Replace the worker and drain the in-flight request', () =>
        workerReplacement(page, driver, source))
      await expectConvergence(driver, ['index'])
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(document)
      await expectHidden(electronApp)
    } finally {
      await restoreApproval()
    }
  })

  test('updates a folder directory and styles across hidden windows without reaching paired clients', async ({
    electronApp,
    registerPostElectronShutdownCleanup
  }, info) => {
    test.setTimeout(240_000)
    const quirkyPage = await electronApp.firstWindow({ timeout: TIMEOUT })
    await expectPackagedEntry(electronApp, quirkyPage, 'local-index.html')
    await quirkyPage.waitForLoadState('domcontentloaded')
    const driver = await createLocalModulesProductDriver(electronApp, quirkyPage)
    const source = await createLocalModulesFolder([TOOLBAR, SHARED_STYLE])
    registerPostElectronShutdownCleanup(source.dispose)
    const data = await createLocalModulesFolder([])
    registerPostElectronShutdownCleanup(data.dispose)
    const workspace = await test.step('Open the ordinary folder in desktop Files', async () => {
      const id = await addNotesFolder(quirkyPage, data)
      await openExplorer(quirkyPage)
      await expect(noteRow(quirkyPage)).toBeVisible({ timeout: TIMEOUT })
      await expect(toolbarTitle(quirkyPage)).toHaveText(PROJECT)
      return id
    })

    const { page: popout } = await test.step('Open the installed local Dashboard popout', () =>
      openLocalDashboard(electronApp, quirkyPage))
    const offer = await createRuntimeDesktopPairingOffer(quirkyPage)
    const phone = pairMobileClient(await createDesktopMobilePairingOffer(quirkyPage))
    const restoreApproval = await stubLocalModuleApproval(electronApp)
    try {
      const web = await test.step('Launch the paired web client', () =>
        launchPairedWebClient(electronApp, offer))
      try {
        const phoneWorkspace = async () => {
          const { worktrees } = await phone.call<{ worktrees: RuntimeWorktreePsSummary[] }>(
            'worktree.ps',
            { limit: 200 }
          )
          return worktrees.find((row) => row.path === data.root)
        }
        await test.step('Confirm stock behavior on the paired clients', async () => {
          await activateWorkspace(web.page, workspace)
          await openExplorer(web.page, 'web')
          await expect(noteRow(web.page)).toBeVisible({ timeout: TIMEOUT })
          await expectPairedWebIsStock(web.page)
          expect(await phoneWorkspace()).toMatchObject({ worktreeId: workspace, path: data.root })
        })
        const firstDocuments = await Promise.all(
          [quirkyPage, popout, web.page].map((page) => page.evaluate(() => performance.timeOrigin))
        )

        const directoryId = await test.step('Attach the folder source and edit Files', async () => {
          const preview = (await driver.cli(['preview', DIRECTORY], source.root)).preview
          expect(preview).toMatchObject({ root: source.root, moduleIds: [TOOLBAR] })
          await source.write(TOOLBAR, titleEdit(source, 'repoName + " · directory edit"'))
          const id = bindingId(await driver.cli(['attach', DIRECTORY], source.root))
          await expect(toolbarTitle(quirkyPage)).toHaveText(`${PROJECT} · directory edit`, {
            timeout: TIMEOUT
          })
          await expect(toolbarTitle(quirkyPage)).toHaveAttribute('title', PROJECT)
          return id
        })

        await test.step('Discover new modules, then watch later helper saves', async () => {
          const makeLabel = (value: string) =>
            `export function folderLabel(name: string): string { return name + ${JSON.stringify(` · ${value}`)} }\n`
          await source.write(HELPER, makeLabel('new helper'))
          await source.write(BARREL, "export { folderLabel } from '../folder-label'\n")
          await source.write(
            LINKED_STYLE,
            `[data-explorer-toolbar] { ${LINKED_PROPERTY}: linked; }\n`
          )
          const styled = replaceLocalModuleSource(
            titleEdit(source, 'folderLabel(repoName)'),
            'min-w-0 flex-1 truncate text-xs font-medium text-foreground',
            'min-w-0 flex-1 truncate text-xs font-medium text-foreground z-[31415]'
          )
          await source.write(
            TOOLBAR,
            `import { folderLabel } from './folder-labels'\nimport './folder-label.css'\n${styled}`
          )
          await expect(toolbarTitle(quirkyPage)).toHaveText(`${PROJECT} · new helper`, {
            timeout: TIMEOUT
          })
          await expect(toolbarTitle(quirkyPage)).toHaveCSS('z-index', '31415')
          await expect(toolbarTitle(quirkyPage)).toHaveCSS(LINKED_PROPERTY, 'linked')
          await source.write(HELPER, makeLabel('helper saved again'))
          await expect(toolbarTitle(quirkyPage)).toHaveText(`${PROJECT} · helper saved again`, {
            timeout: TIMEOUT
          })
        })

        const styleId = await test.step('Apply shared CSS to existing windows', async () => {
          await editSharedStyle(source, 'first')
          const id = bindingId(await driver.cli(['attach', SHARED_STYLE], source.root))
          await expectConvergence(driver, ['index', 'popout'])
          for (const page of [quirkyPage, popout]) {
            await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, 'first')
          }
          return id
        })

        const space = await test.step('Open Space on the current revision', async () => {
          const [space] = await Promise.all([
            electronApp.waitForEvent('window', { timeout: TIMEOUT }),
            quirkyPage.evaluate(() => {
              const api = window.api.workspaceSpace
              if (!api.openWindow) {
                throw new Error('Expected the workspace space preload to expose openWindow')
              }
              return api.openWindow()
            })
          ])
          await expectPackagedEntry(electronApp, space, 'local-space.html')
          await expect(rootStyle(space)).toHaveCSS(STYLE_PROPERTY, 'first', { timeout: TIMEOUT })
          await expectConvergence(driver, ['index', 'popout', 'space'])
          return space
        })
        const spaceDocument = await space.evaluate(() => performance.timeOrigin)

        await test.step('Keep local module commands out of both auxiliary preloads', async () => {
          for (const page of [popout, space]) {
            expect(
              await page.evaluate(() => ({
                command: typeof window.api.localModules?.command,
                snapshot: typeof window.api.localModules?.snapshot
              })),
              `Local Modules API contracts for ${page.url()}`
            ).toEqual({ command: 'undefined', snapshot: 'function' })
          }
          expect((await driver.status()).bindings.map(({ id }) => id)).toEqual(
            expect.arrayContaining([directoryId, styleId])
          )
        })

        await test.step('Propagate a shared CSS save to every desktop entry', async () => {
          await editSharedStyle(source, 'second')
          await expectConvergence(driver, ['index', 'popout', 'space'])
          for (const page of [quirkyPage, popout, space]) {
            await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, 'second', { timeout: TIMEOUT })
          }
          await screenshot(quirkyPage, info, 'packaged-local-folder-helper')
          await screenshot(space, info, 'packaged-local-new-space')
        })
        await test.step('Read the note in paired web and reject the phone snapshot', async () => {
          await expectPairedWebIsStock(web.page)
          await noteRow(web.page).dblclick({ timeout: TIMEOUT })
          await expectNotesEditor(web.page, NOTE_TEXT)
          expect(await phoneWorkspace()).toMatchObject({ worktreeId: workspace, path: data.root })
          expect(await phone.request(LOCAL_MODULES_CHANNELS.snapshot)).toMatchObject({
            ok: false,
            error: { code: 'forbidden' }
          })
        })

        await test.step('Restore both installed versions without navigating any window', async () => {
          await driver.cli(['detach', directoryId])
          await expect(toolbarTitle(quirkyPage)).toHaveText(PROJECT, { timeout: TIMEOUT })
          await expect(toolbarTitle(quirkyPage)).toHaveCSS('z-index', 'auto')
          await expect(toolbarTitle(quirkyPage)).toHaveCSS(LINKED_PROPERTY, '')
          await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, 'second')
          await driver.cli(['detach', styleId])
          await expectConvergence(driver, ['index', 'popout', 'space'])
          for (const page of [quirkyPage, popout, space]) {
            await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, '')
          }
          expect(
            await Promise.all(
              [quirkyPage, popout, web.page, space].map((page) =>
                page.evaluate(() => performance.timeOrigin)
              )
            )
          ).toEqual([...firstDocuments, spaceDocument])
          await expectHidden(electronApp)
        })
      } finally {
        await web.dispose()
      }
    } finally {
      phone.dispose()
      await restoreApproval()
    }
  })

  test('uses an older paired host while deferring only the edit that requires a newer capability', async ({
    electronApp,
    registerPostElectronShutdownCleanup
  }, info) => {
    test.setTimeout(240_000)
    if (!olderExecutable || !executable) {
      throw new Error(
        'The packaged older-host gate requires both current and previous release executables'
      )
    }
    const quirkyPage = await electronApp.firstWindow({ timeout: TIMEOUT })
    await expectPackagedEntry(electronApp, quirkyPage, 'local-index.html')
    await quirkyPage.waitForLoadState('domcontentloaded')
    const driver = await createLocalModulesProductDriver(electronApp, quirkyPage)
    const source = await createLocalModulesFolder([TOOLBAR])
    registerPostElectronShutdownCleanup(source.dispose)
    const local = await createLocalModulesFolder([])
    registerPostElectronShutdownCleanup(local.dispose)
    const older = await createLocalModulesFolder([])
    registerPostElectronShutdownCleanup(older.dispose)
    const localId = await addNotesFolder(quirkyPage, local)
    await older.write(`${OLDER_PROJECT}/old-server.md`, '# Live from the released server\n')
    const host = await launchPackagedServeHost(olderExecutable)
    try {
      await host.client.call('repo.add', { path: join(older.root, OLDER_PROJECT), kind: 'folder' })
      const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
      const paired = await runPackagedQuirkyCli(executable, userData, [
        'environment',
        'add',
        '--name',
        OLDER_SERVER,
        '--pairing-code',
        host.offer.pairingUrl,
        '--json'
      ])
      expect(paired.code, 'the installed CLI must pair against the released host').toBe(0)
      const capabilityStatus = await quirkyPage.evaluate(async (name) => {
        const environment = (await window.api.runtimeEnvironments.list()).find(
          (item) => item.name === name
        )
        if (!environment) {
          throw new Error('Released host pairing was not available in the desktop')
        }
        const remote = await window.api.runtimeEnvironments.getStatus({
          selector: environment.id,
          timeoutMs: 20_000
        })
        if (!remote.ok) {
          throw new Error(`${remote.error.code}: ${remote.error.message}`)
        }
        const local = await window.api.runtime.getStatus()
        return {
          environmentId: environment.id,
          local: local.capabilities,
          remote: remote.result.capabilities,
          release: remote.result.appVersion
        }
      }, OLDER_SERVER)
      expect(capabilityStatus.local).toContain(ISSUE_WORKFLOWS_RUNTIME_CAPABILITY)
      expect(capabilityStatus.remote?.length ?? 0).toBeGreaterThan(0)
      expect(capabilityStatus.remote).not.toContain(ISSUE_WORKFLOWS_RUNTIME_CAPABILITY)
      await info.attach('packaged-local-older-host-capabilities', {
        body: JSON.stringify(capabilityStatus, null, 2),
        contentType: 'application/json'
      })

      const document = await quirkyPage.evaluate(() => performance.timeOrigin)
      await test.step('Load the released server projects through Settings', async () => {
        await quirkyPage.getByRole('button', { name: 'Account', exact: true }).click()
        await quirkyPage.getByRole('menuitem', { name: 'Settings', exact: true }).click()
        await quirkyPage.getByRole('button', { name: 'Remote Quirky Servers', exact: true }).click()
        // The CLI saved the pairing and getStatus verified it. Switching the default in
        // Settings is what asks this window to hydrate the server's projects and worktrees.
        const defaultHost = quirkyPage.getByRole('combobox', {
          name: 'New projects open on',
          exact: true
        })
        await defaultHost.click({ timeout: TIMEOUT })
        await quirkyPage.getByRole('option', { name: OLDER_SERVER, exact: true }).click()
        const confirm = quirkyPage.getByRole('dialog', { name: 'Switch Server', exact: true })
        await confirm.getByRole('button', { name: 'Switch', exact: true }).click()
        await expect(confirm).toBeHidden({ timeout: TIMEOUT })
        await expect(defaultHost).toHaveText(OLDER_SERVER)
        await quirkyPage.getByRole('button', { name: 'Close settings', exact: true }).click()
      })

      const remoteWorkspace = quirkyPage
        .getByRole('listbox', { name: 'Worktrees' })
        .getByRole('option')
        .filter({ has: quirkyPage.getByText(OLDER_PROJECT, { exact: true }) })
      const remoteId = await remoteWorkspace.getAttribute('data-worktree-id', { timeout: TIMEOUT })
      if (!remoteId) {
        throw new Error('The released server folder was not discovered')
      }
      await activateWorkspace(quirkyPage, remoteId)
      await openExplorer(quirkyPage)
      await expect(toolbarTitle(quirkyPage)).toHaveText(OLDER_PROJECT, { timeout: TIMEOUT })
      await expect(fileRow(quirkyPage, 'old-server.md')).toBeVisible({ timeout: TIMEOUT })
      await expectConvergence(driver, ['index'])
      const { revision: stockRevision } = await driver.status()
      const marker = ' · requires new runtime'
      await source.write(
        TOOLBAR,
        `${titleEdit(source, `repoName + ${JSON.stringify(marker)}`)}\nexport const localModuleRequires = ${JSON.stringify([ISSUE_WORKFLOWS_RUNTIME_CAPABILITY])}\n`
      )
      const restoreApproval = await stubLocalModuleApproval(electronApp)
      let edit: LocalModuleResult
      try {
        edit = await driver.cli(['attach', TOOLBAR], source.root)
      } finally {
        await restoreApproval()
      }
      const id = bindingId(edit)
      const deferredRevision = edit.status.revision
      expect(deferredRevision).toBeGreaterThan(stockRevision)
      await expect
        .poll(
          async () => (await driver.status()).windows.find((window) => window.entry === 'index'),
          { timeout: TIMEOUT }
        )
        .toMatchObject({
          activeRevision: stockRevision,
          pendingRevision: deferredRevision,
          error: `Missing local module capabilities on runtime ${capabilityStatus.environmentId}: ${ISSUE_WORKFLOWS_RUNTIME_CAPABILITY}`
        })
      await expect(toolbarTitle(quirkyPage)).toHaveText(OLDER_PROJECT)
      await fileRow(quirkyPage, 'old-server.md').dblclick()
      await expect(await waitForRichMarkdownEditor(quirkyPage)).toContainText(
        'Live from the released server'
      )

      // The released server remains the default for new projects. The active workspace's
      // local owner must be enough to reconcile the same revision without rebuilding it.
      await activateWorkspace(quirkyPage, localId)
      await expect(toolbarTitle(quirkyPage)).toHaveText(`${PROJECT}${marker}`, { timeout: TIMEOUT })
      await expectConvergence(driver, ['index'])
      expect((await driver.status()).revision).toBe(deferredRevision)
      const remoteSnapshot = await quirkyPage.evaluate(
        ({ selector, method }) => window.api.runtimeEnvironments.call({ selector, method }),
        { selector: capabilityStatus.environmentId, method: LOCAL_MODULES_CHANNELS.snapshot }
      )
      expect(
        remoteSnapshot,
        'the live paired server cannot serve the local snapshot'
      ).toMatchObject({
        ok: false,
        error: { code: 'method_not_found' }
      })
      expect(await quirkyPage.evaluate(() => performance.timeOrigin)).toBe(document)
      await driver.cli(['detach', id])
      await expect(toolbarTitle(quirkyPage)).toHaveText(PROJECT)
      await expectHidden(electronApp)
    } finally {
      await host.dispose()
    }
  })
})

async function stubModeDialogs(app: ElectronApplication) {
  return app.evaluateHandle(({ dialog }) => {
    let enableAttempts = 0
    const requests: string[] = []
    const original = dialog.showMessageBox
    dialog.showMessageBox = (...args: [MessageBoxOptions] | [BaseWindow, MessageBoxOptions]) => {
      const options = args.length === 1 ? args[0] : args[1]
      const enabling = options.message === 'Enable Local Modules?'
      if (!enabling && options.message !== 'Reset Local Modules?') {
        return args.length === 1 ? original(args[0]) : original(args[0], args[1])
      }
      const action = enabling ? 'Enable and Reload' : 'Reset and Load Stock'
      if (
        options.buttons?.[0] !== 'Cancel' ||
        options.buttons[1] !== action ||
        options.defaultId !== 0 ||
        options.cancelId !== 0
      ) {
        throw new Error(`${options.message} must offer ${action} and default to Cancel`)
      }
      requests.push(options.message)
      return Promise.resolve({
        response: enabling && enableAttempts++ === 0 ? 0 : 1,
        checkboxChecked: false
      })
    }
    return {
      requests,
      restore: () => {
        dialog.showMessageBox = original
      }
    }
  })
}

test('protects unsaved work on mode change, then resets natively and recovers a crashed local renderer to stock', async ({
  electronApp,
  registerPostElectronShutdownCleanup
}, info) => {
  test.setTimeout(240_000)
  const quirkyPage = await electronApp.firstWindow({ timeout: TIMEOUT })
  const stockUrl = await expectPackagedEntry(electronApp, quirkyPage, 'index.html')
  const localUrl = new URL('local-index.html', stockUrl).href
  await quirkyPage.waitForLoadState('domcontentloaded')
  const driver = await createLocalModulesProductDriver(electronApp, quirkyPage)
  const source = await createLocalModulesFolder([SHARED_STYLE])
  registerPostElectronShutdownCleanup(source.dispose)
  const data = await createLocalModulesFolder([])
  registerPostElectronShutdownCleanup(data.dispose)
  const { workspace, editor } =
    await test.step('Open the real note from stock desktop Files', async () => {
      const workspace = await addNotesFolder(quirkyPage, data)
      await openExplorer(quirkyPage)
      await noteRow(quirkyPage).dblclick({ timeout: TIMEOUT })
      return { workspace, editor: await expectNotesEditor(quirkyPage, NOTE_TEXT) }
    })
  const notePath = join(data.root, NOTES)
  const draft = ' kept across the safe reload'
  const savedText = `${NOTE_TEXT}${draft}`
  const noteTab = quirkyPage.locator('[data-tab-id]').filter({
    has: quirkyPage.getByText(NOTES, { exact: true })
  })
  const dirtyNote = noteTab.locator('[data-tab-dirty="true"]')
  const document = await quirkyPage.evaluate(() => performance.timeOrigin)
  const navigations: string[] = []
  quirkyPage.on('framenavigated', (frame) => {
    if (frame === quirkyPage.mainFrame()) {
      navigations.push(frame.url())
    }
  })
  const dialogs = await stubModeDialogs(electronApp)
  const restoreApproval = await stubLocalModuleApproval(electronApp)
  let approvalCount = 0
  try {
    await test.step('Veto switching with a live PTY, then close its terminal', async () => {
      const hasLiveTerminal = () =>
        quirkyPage.evaluate(async (id) => {
          const sessions = await window.api.pty.listSessions({ connectionId: null })
          return sessions.some((session) => session.worktreeId === id && !session.exiting)
        }, workspace)
      await expect
        .poll(hasLiveTerminal, { timeout: TIMEOUT, message: 'the folder must have a live PTY' })
        .toBe(true)
      const blocked = await driver.command({ action: 'mode', enabled: true })
      expect(blocked.status.enabled).toBe(false)
      expect(blocked.status.error).toContain('Park or close live terminals')
      expect(await dialogs.evaluate(({ requests }) => requests)).toEqual([])
      expect(await quirkyPage.evaluate(() => performance.timeOrigin)).toBe(document)
      // Terminal tabs include their (possibly updated) label; the note says only "Close tab".
      const closeTerminal = quirkyPage.getByRole('button', { name: /^Close tab .+$/ })
      await expect(closeTerminal).toHaveCount(1)
      await closeTerminal.click({ timeout: TIMEOUT })
      const confirmation = quirkyPage.getByRole('dialog', {
        name: 'Stop running command?',
        exact: true
      })
      await expect
        .poll(async () => (await confirmation.isVisible()) || (await closeTerminal.count()) === 0, {
          timeout: TIMEOUT,
          message: 'the terminal tab should close or present its running-command confirmation'
        })
        .toBe(true)
      if (await confirmation.isVisible()) {
        await confirmation.getByRole('button', { name: 'Stop and Close', exact: true }).click()
      }
      await expect(closeTerminal).toHaveCount(0, { timeout: TIMEOUT })
      await expect.poll(hasLiveTerminal, { timeout: TIMEOUT }).toBe(false)
      await expect(editor).toContainText(NOTE_TEXT)
    })

    await test.step('Veto switching with a dirty note and preserve the draft', async () => {
      await editor.getByText(NOTE_TEXT, { exact: true }).click({ timeout: TIMEOUT })
      await editor.press('Meta+ArrowRight')
      await quirkyPage.keyboard.insertText(draft)
      await expect(editor).toContainText(savedText)
      await expect(dirtyNote).toHaveCount(1)

      const blocked = await driver.command({ action: 'mode', enabled: true })
      expect(blocked.status.enabled).toBe(false)
      expect(blocked.status.error).toContain('unsaved editor changes')
      expect(blocked.status.error).not.toContain('Park or close live terminals')
      expect(await dialogs.evaluate(({ requests }) => requests)).toEqual([])
      expect(await quirkyPage.evaluate(() => performance.timeOrigin)).toBe(document)
      await expect(editor).toContainText(savedText)
      expect(await readFile(notePath, 'utf8')).toBe(`${NOTE_TEXT}\n`)
    })

    await test.step('Save the note, then cancel the native enable prompt', async () => {
      await editor.press('ControlOrMeta+s')
      await expect.poll(() => readFile(notePath, 'utf8'), { timeout: TIMEOUT }).toContain(savedText)
      await expect(noteTab).toBeVisible()
      await expect(dirtyNote).toHaveCount(0)
      const canceled = await driver.command({ action: 'mode', enabled: true })
      expect(canceled.status.enabled).toBe(false)
      expect(canceled.status.error).toContain('switch was canceled')
      expect(await dialogs.evaluate(({ requests }) => requests)).toEqual(['Enable Local Modules?'])
      expect(await quirkyPage.evaluate(() => performance.timeOrigin)).toBe(document)
    })

    await test.step('Approve a safe reload and restore the saved editor', async () => {
      await driver.cli(['mode', 'on'])
      await expect(quirkyPage).toHaveURL(localUrl, { timeout: TIMEOUT })
      await expectNotesEditor(quirkyPage, savedText)
      expect(await quirkyPage.evaluate(() => performance.timeOrigin)).not.toBe(document)
      expect(navigations).toEqual([localUrl])
      await editSharedStyle(source, 'recovery')
      bindingId(await driver.cli(['attach', SHARED_STYLE], source.root))
      await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, 'recovery', {
        timeout: TIMEOUT
      })
    })

    await test.step('Reset through the native menu and reload the installed renderer', async () => {
      await electronApp.evaluate(({ BrowserWindow, Menu }, url) => {
        const window = BrowserWindow.getAllWindows().find(
          (candidate) => candidate.webContents.getURL() === url
        )
        const reset = Menu.getApplicationMenu()?.getMenuItemById('reset-local-modules')
        if (!window || !reset?.enabled) {
          throw new Error('Local modules native reset is not available')
        }
        reset.click(reset, window, { triggeredByAccelerator: false })
      }, localUrl)
      await expect(quirkyPage).toHaveURL(stockUrl, { timeout: TIMEOUT })
      await expectNotesEditor(quirkyPage, savedText)
      expect(await driver.status()).toMatchObject({ enabled: false, bindings: [] })
      expect(
        await quirkyPage.evaluate(() => ({
          runtime: Reflect.has(globalThis, '__quirkyLocalModules'),
          snapshot: typeof window.api.localModules?.snapshot
        }))
      ).toEqual({ runtime: false, snapshot: 'undefined' })
      await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, '')
      await screenshot(quirkyPage, info, 'packaged-local-native-reset')
    })

    await test.step('Enable the local renderer again and request a fresh approval', async () => {
      await driver.cli(['mode', 'on'])
      await expect(quirkyPage).toHaveURL(localUrl, { timeout: TIMEOUT })
      await expectNotesEditor(quirkyPage, savedText)
      await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, '')
      expect(await driver.status()).toMatchObject({ enabled: true, bindings: [] })
      bindingId(await driver.cli(['attach', SHARED_STYLE], source.root))
      await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, 'recovery', {
        timeout: TIMEOUT
      })
      expect(await dialogs.evaluate(({ requests }) => requests)).toEqual([
        'Enable Local Modules?',
        'Enable Local Modules?',
        'Reset Local Modules?',
        'Enable Local Modules?'
      ])
    })
  } finally {
    try {
      approvalCount = (await restoreApproval()).length
    } finally {
      await dialogs.evaluate((stub) => stub.restore())
      await dialogs.dispose()
    }
  }
  expect(approvalCount, 'reset must revoke the grant, not just remove its styles').toBe(2)
  expect(navigations).toEqual([localUrl, stockUrl, localUrl])

  const { page: sibling, url: siblingUrl } = await test.step('Open a local Dashboard sibling', () =>
    openLocalDashboard(electronApp, quirkyPage))
  await expect(rootStyle(sibling)).toHaveCSS(STYLE_PROPERTY, 'recovery', { timeout: TIMEOUT })
  const siblingDocument = await sibling.evaluate(() => performance.timeOrigin)

  await test.step('Recover the crashed index without navigating the sibling', async () => {
    // The app's native watchdog owns recovery. Observe its WebContents because
    // the Playwright page itself may no longer be usable after a renderer crash.
    const recovery = await electronApp.evaluateHandle(({ BrowserWindow }, url) => {
      const window = BrowserWindow.getAllWindows().find(
        (candidate) => candidate.webContents.getURL() === url
      )
      if (!window) {
        throw new Error('Local renderer missing before simulated crash')
      }
      const contents = window.webContents
      let crashed = false
      let loaded = ''
      const onGone = () => {
        crashed = true
      }
      const onLoad = () => {
        loaded = contents.getURL()
      }
      contents.once('render-process-gone', onGone)
      contents.on('did-finish-load', onLoad)
      contents.forcefullyCrashRenderer()
      return {
        status: () => ({ crashed, loaded }),
        dispose: () => {
          contents.off('render-process-gone', onGone)
          contents.off('did-finish-load', onLoad)
        }
      }
    }, localUrl)
    try {
      await expect
        .poll(() => recovery.evaluate((probe) => probe.status()), { timeout: TIMEOUT })
        .toEqual({ crashed: true, loaded: stockUrl })
      expect((await driver.cli(['status'])).status).toMatchObject({ enabled: false, bindings: [] })
      await expect(rootStyle(sibling)).toHaveCSS(STYLE_PROPERTY, '', { timeout: TIMEOUT })
      await expect(sibling).toHaveURL(siblingUrl)
      expect(await sibling.evaluate(() => performance.timeOrigin)).toBe(siblingDocument)
      expect(await readFile(notePath, 'utf8')).toContain(savedText)
      await expectHidden(electronApp)
    } finally {
      await recovery.evaluate((probe) => probe.dispose())
      await recovery.dispose()
    }
  })
})
