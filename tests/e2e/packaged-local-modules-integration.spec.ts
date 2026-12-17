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

async function openExplorer(page: Page): Promise<void> {
  const title = toolbarTitle(page)
  if (await title.isVisible()) {
    return
  }
  const explorerName = /^Explorer(?:\s|\(|$)/
  const explorer = page.getByRole('button', { name: explorerName })
  const overflow = page.getByRole('button', { name: 'More sidebar tabs' })
  if (!(await explorer.isVisible()) && !(await overflow.isVisible())) {
    await page.getByRole('button', { name: 'Toggle right sidebar', exact: true }).click()
  }
  await expect(title.or(explorer).or(overflow).first()).toBeVisible({ timeout: TIMEOUT })
  if (!(await title.isVisible())) {
    if (await explorer.isVisible()) {
      await explorer.click()
    } else {
      await overflow.click()
      await page.getByRole('menuitem', { name: explorerName }).click()
    }
  }
  await expect(title).toBeVisible({ timeout: TIMEOUT })
}

function titleEdit(folder: LocalModulesFolder, expression: string): string {
  return replaceLocalModuleSource(folder.source(TOOLBAR), '{repoName}', `{${expression}}`)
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
        { timeout: TIMEOUT }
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
        {
          timeout: TIMEOUT
        }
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

  test('updates a folder directory, styles and a live worker across hidden windows without reaching paired clients', async ({
    electronApp,
    registerPostElectronShutdownCleanup
  }, info) => {
    test.setTimeout(240_000)
    const quirkyPage = await electronApp.firstWindow({ timeout: TIMEOUT })
    await expectPackagedEntry(electronApp, quirkyPage, 'local-index.html')
    await quirkyPage.waitForLoadState('domcontentloaded')
    const driver = await createLocalModulesProductDriver(electronApp, quirkyPage)
    const source = await createLocalModulesFolder([TOOLBAR, SHARED_STYLE, WORKER])
    registerPostElectronShutdownCleanup(source.dispose)
    const data = await createLocalModulesFolder([])
    registerPostElectronShutdownCleanup(data.dispose)
    const workspace = await addNotesFolder(quirkyPage, data)
    await openExplorer(quirkyPage)
    await expect(fileRow(quirkyPage, NOTES)).toBeVisible()
    await expect(toolbarTitle(quirkyPage)).toHaveText(PROJECT)

    const [popout] = await Promise.all([
      electronApp.waitForEvent('window', { timeout: TIMEOUT }),
      quirkyPage.evaluate(() => window.api.dashboard.openPopout())
    ])
    await expectPackagedEntry(electronApp, popout, 'local-popout.html')
    const offer = await createRuntimeDesktopPairingOffer(quirkyPage)
    const phone = pairMobileClient(await createDesktopMobilePairingOffer(quirkyPage))
    const restoreApproval = await stubLocalModuleApproval(electronApp)
    try {
      const web = await launchPairedWebClient(electronApp, offer)
      try {
        await activateWorkspace(web.page, workspace)
        await openExplorer(web.page)
        await expect(fileRow(web.page, NOTES)).toBeVisible()
        await expectPairedWebIsStock(web.page)
        const phoneWorkspace = async () => {
          const { worktrees } = await phone.call<{ worktrees: RuntimeWorktreePsSummary[] }>(
            'worktree.ps',
            { limit: 200 }
          )
          return worktrees.find((row) => row.path === data.root)
        }
        expect(await phoneWorkspace()).toMatchObject({ worktreeId: workspace, path: data.root })
        const firstDocuments = await Promise.all(
          [quirkyPage, popout, web.page].map((page) => page.evaluate(() => performance.timeOrigin))
        )

        const preview = (await driver.cli(['preview', DIRECTORY], source.root)).preview
        expect(preview).toMatchObject({ root: source.root, moduleIds: [TOOLBAR] })
        await source.write(TOOLBAR, titleEdit(source, 'repoName + " · directory edit"'))
        const directoryId = bindingId(await driver.cli(['attach', DIRECTORY], source.root))
        await expect(toolbarTitle(quirkyPage)).toHaveText(`${PROJECT} · directory edit`, {
          timeout: TIMEOUT
        })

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

        await editSharedStyle(source, 'first')
        const styleId = bindingId(await driver.cli(['attach', SHARED_STYLE], source.root))
        await expectConvergence(driver, ['index', 'popout'])
        for (const page of [quirkyPage, popout]) {
          await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, 'first')
        }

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
        const spaceDocument = await space.evaluate(() => performance.timeOrigin)
        await expectConvergence(driver, ['index', 'popout', 'space'])

        await expect(
          popout.evaluate(() => {
            const api = window.api.localModules
            if (!api?.command) {
              throw new Error('Missing local modules command in production auxiliary preload')
            }
            return api.command({ action: 'reset' })
          })
        ).rejects.toThrow(/Untrusted local modules command/)
        expect((await driver.status()).bindings.map(({ id }) => id)).toEqual(
          expect.arrayContaining([directoryId, styleId])
        )

        await test.step('the old font request drains after the replacement handles a new one', async () => {
          await workerReplacement(quirkyPage, driver, source)
        })
        await editSharedStyle(source, 'second')
        await expectConvergence(driver, ['index', 'popout', 'space'])
        for (const page of [quirkyPage, popout, space]) {
          await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, 'second', { timeout: TIMEOUT })
        }
        await screenshot(quirkyPage, info, 'packaged-local-folder-helper')
        await screenshot(space, info, 'packaged-local-new-space')
        await expectPairedWebIsStock(web.page)
        await fileRow(web.page, NOTES).dblclick()
        await expect(await waitForRichMarkdownEditor(web.page)).toContainText(NOTE_TEXT)
        expect(await phoneWorkspace()).toMatchObject({ worktreeId: workspace, path: data.root })
        expect(await phone.request(LOCAL_MODULES_CHANNELS.snapshot)).toMatchObject({
          ok: false,
          error: { code: 'forbidden' }
        })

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

      const remoteWorkspace = quirkyPage.getByRole('option').filter({
        has: quirkyPage.getByText(OLDER_PROJECT, { exact: true })
      })
      const remoteId = await remoteWorkspace.getAttribute('data-worktree-id', { timeout: TIMEOUT })
      if (!remoteId) {
        throw new Error('The released server folder was not discovered')
      }
      await activateWorkspace(quirkyPage, remoteId)
      await openExplorer(quirkyPage)
      await expect(fileRow(quirkyPage, 'old-server.md')).toBeVisible({ timeout: TIMEOUT })
      const document = await quirkyPage.evaluate(() => performance.timeOrigin)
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
      await expect
        .poll(
          async () =>
            (await driver.status()).windows.find((window) => window.entry === 'index')?.error,
          {
            timeout: TIMEOUT
          }
        )
        .toContain(ISSUE_WORKFLOWS_RUNTIME_CAPABILITY)
      const deferredRevision = (await driver.status()).revision
      await expect(toolbarTitle(quirkyPage)).not.toContainText(marker)
      await fileRow(quirkyPage, 'old-server.md').dblclick()
      await expect(await waitForRichMarkdownEditor(quirkyPage)).toContainText(
        'Live from the released server'
      )

      await activateWorkspace(quirkyPage, localId)
      await expect(toolbarTitle(quirkyPage)).toHaveText(`${PROJECT}${marker}`, { timeout: TIMEOUT })
      await expectConvergence(driver, ['index'])
      expect((await driver.status()).revision).toBe(deferredRevision)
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
      if (options.message === 'Enable Local Modules?') {
        requests.push(options.message)
        if (options.buttons?.[0] !== 'Cancel' || options.buttons[1] !== 'Enable and Reload') {
          throw new Error('Mode change did not ask before reloading Quirky')
        }
        return Promise.resolve({ response: enableAttempts++ === 0 ? 0 : 1, checkboxChecked: false })
      }
      if (options.message === 'Reset Local Modules?') {
        requests.push(options.message)
        if (options.buttons?.[0] !== 'Cancel' || options.buttons[1] !== 'Reset and Load Stock') {
          throw new Error('Native reset did not ask before discarding local modules')
        }
        return Promise.resolve({ response: 1, checkboxChecked: false })
      }
      return args.length === 1 ? original(args[0]) : original(args[0], args[1])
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
  await addNotesFolder(quirkyPage, data)
  await openExplorer(quirkyPage)
  await fileRow(quirkyPage, NOTES).dblclick()
  const editor = await waitForRichMarkdownEditor(quirkyPage)
  const draft = ' kept across the safe reload'
  await editor.getByText(NOTE_TEXT, { exact: true }).click()
  await quirkyPage.keyboard.press('Meta+ArrowRight')
  await quirkyPage.keyboard.insertText(draft)
  await expect(editor).toContainText(`${NOTE_TEXT}${draft}`)
  const dirtyNote = quirkyPage
    .locator('[data-tab-id]')
    .filter({ hasText: NOTES })
    .locator('[data-tab-dirty="true"]')
  await expect(dirtyNote).toHaveCount(1)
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
    const blocked = await driver.command({ action: 'mode', enabled: true })
    expect(blocked.status.enabled).toBe(false)
    expect(blocked.status.error).toMatch(/unsaved|save .* before/i)
    expect(await dialogs.evaluate(({ requests }) => requests)).toEqual([])
    expect(await quirkyPage.evaluate(() => performance.timeOrigin)).toBe(document)
    await expect(editor).toContainText(`${NOTE_TEXT}${draft}`)
    expect(await readFile(join(data.root, NOTES), 'utf8')).toBe(`${NOTE_TEXT}\n`)

    await quirkyPage.keyboard.press('Meta+s')
    await expect
      .poll(() => readFile(join(data.root, NOTES), 'utf8'))
      .toContain(`${NOTE_TEXT}${draft}`)
    await expect(dirtyNote).toHaveCount(0)
    const canceled = await driver.command({ action: 'mode', enabled: true })
    expect(canceled.status.enabled).toBe(false)
    expect(await quirkyPage.evaluate(() => performance.timeOrigin)).toBe(document)

    await driver.cli(['mode', 'on'])
    await expect(quirkyPage).toHaveURL(localUrl, { timeout: TIMEOUT })
    await quirkyPage.waitForLoadState('domcontentloaded')
    await expect(await waitForRichMarkdownEditor(quirkyPage)).toContainText(`${NOTE_TEXT}${draft}`)
    expect(await quirkyPage.evaluate(() => performance.timeOrigin)).not.toBe(document)
    expect(navigations).toEqual([localUrl])
    await editSharedStyle(source, 'recovery')
    bindingId(await driver.cli(['attach', SHARED_STYLE], source.root))
    await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, 'recovery', { timeout: TIMEOUT })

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
    await quirkyPage.waitForLoadState('domcontentloaded')
    expect(await driver.status()).toMatchObject({ enabled: false, bindings: [] })
    expect(await quirkyPage.evaluate(() => Reflect.has(globalThis, '__quirkyLocalModules'))).toBe(
      false
    )
    await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, '')
    await screenshot(quirkyPage, info, 'packaged-local-native-reset')

    await driver.cli(['mode', 'on'])
    await expect(quirkyPage).toHaveURL(localUrl, { timeout: TIMEOUT })
    await quirkyPage.waitForLoadState('domcontentloaded')
    await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, '')
    expect(await driver.status()).toMatchObject({ enabled: true, bindings: [] })
    bindingId(await driver.cli(['attach', SHARED_STYLE], source.root))
    await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, 'recovery', { timeout: TIMEOUT })
    expect(await dialogs.evaluate(({ requests }) => requests)).toEqual([
      'Enable Local Modules?',
      'Enable Local Modules?',
      'Reset Local Modules?',
      'Enable Local Modules?'
    ])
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

  const [sibling] = await Promise.all([
    electronApp.waitForEvent('window', { timeout: TIMEOUT }),
    quirkyPage.evaluate(() => window.api.dashboard.openPopout())
  ])
  const siblingUrl = await expectPackagedEntry(electronApp, sibling, 'local-popout.html')
  await expect(rootStyle(sibling)).toHaveCSS(STYLE_PROPERTY, 'recovery', { timeout: TIMEOUT })
  const siblingDocument = await sibling.evaluate(() => performance.timeOrigin)

  const recovery = await electronApp.evaluateHandle(({ BrowserWindow }, url) => {
    const window = BrowserWindow.getAllWindows().find(
      (candidate) => candidate.webContents.getURL() === url
    )
    if (!window) {
      throw new Error('Local renderer missing before simulated crash')
    }
    let crashed = false
    let loaded = ''
    window.webContents.once('render-process-gone', () => {
      crashed = true
    })
    window.webContents.on('did-finish-load', () => {
      loaded = window.webContents.getURL()
    })
    window.webContents.forcefullyCrashRenderer()
    return { status: () => ({ crashed, loaded }) }
  }, localUrl)
  try {
    await expect
      .poll(() => recovery.evaluate((probe) => probe.status()), { timeout: TIMEOUT })
      .toEqual({ crashed: true, loaded: stockUrl })
    expect((await driver.cli(['status'])).status).toMatchObject({ enabled: false, bindings: [] })
    await expect(rootStyle(sibling)).toHaveCSS(STYLE_PROPERTY, '', { timeout: TIMEOUT })
    await expect(sibling).toHaveURL(siblingUrl)
    expect(await sibling.evaluate(() => performance.timeOrigin)).toBe(siblingDocument)
    expect(await readFile(join(data.root, NOTES), 'utf8')).toContain(`${NOTE_TEXT}${draft}`)
    await expectHidden(electronApp)
  } finally {
    await recovery.dispose()
  }
})
