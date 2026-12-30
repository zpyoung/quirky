import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import type { BaseWindow, MessageBoxOptions } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PLUGIN_CATALOG_V2_CAPABILITY } from '../../src/shared/host-runtime-capabilities'
import {
  LOCAL_MODULES_CHANNELS,
  type LocalModuleResult
} from '../../src/shared/local-modules/control'
import {
  DIRECTORY,
  HELPER,
  LINKED_PROPERTY,
  NOTES,
  NOTE_TEXT,
  PROJECT,
  SHARED_STYLE,
  STYLE_PROPERTY,
  TIMEOUT,
  TOOLBAR,
  activateWorkspace,
  addNotesFolder,
  bindingId,
  createLocalModulesFolder,
  dismissObstructingNotifications,
  editSharedStyle,
  expectConvergence,
  expectFolderIcon,
  expectHidden,
  expectNotesEditor,
  expectPackagedEntry,
  fileRow,
  folderLabelSource,
  noteRow,
  openExplorer,
  replaceLocalModuleSource,
  rootStyle,
  screenshot,
  titleEdit,
  toolbarTitle,
  writeFolderExplorerModules,
  writeFolderIcon,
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
import { runPairedWebLocalModulesTest } from './helpers/local-modules-paired-web'
import { expect, test } from './helpers/quirky-app'

const WORKER = 'src/main/local-modules/font-list.worker.ts'
const OLDER_PROJECT = 'Released server files'
const OLDER_SERVER = 'Released server'
const executable = process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE

if (process.env.QUIRKY_LAB_REPORT_DIR !== undefined && !executable) {
  throw new Error('Local modules qualification requires QUIRKY_E2E_PACKAGED_EXECUTABLE')
}
test.skip(!executable, 'requires a packaged Quirky executable')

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
  const fontAInFlight = 'Quirky local fonts A (request in flight)'
  const fontB = 'Quirky local fonts B'
  // Leave time for the watched save while staying below the router's 10 s drain deadline.
  const requestDelayMs = 8_000
  const original = replaceLocalModuleSource(
    source.source(WORKER),
    'export function run(',
    'function installed('
  )
  await source.write(
    WORKER,
    `${original}
let inFlight = false

export async function run(values: string[]): Promise<string[]> {
  if (inFlight) {
    return [...installed(values), ${JSON.stringify(fontAInFlight)}]
  }
  inFlight = true
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ${requestDelayMs})
  await promise
  inFlight = false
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

  const requests = await page.evaluateHandle(async () => {
    let completed = false
    const originalRequest = window.api.settings.listFonts().finally(() => {
      completed = true
    })
    void originalRequest.catch(() => undefined)
    // Send both real IPC requests from the same renderer, in order.
    const probe = await window.api.settings.listFonts()
    return {
      originalRequest,
      probe,
      get completed() {
        return completed
      }
    }
  })
  try {
    expect(
      await requests.evaluate(({ probe }) => probe),
      'worker A must be executing the original request before saving B'
    ).toEqual([...installed, fontAInFlight])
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
    const replacement = await requests.evaluate(async (old) => {
      const fonts = await window.api.settings.listFonts()
      return { fonts, completed: old.completed }
    })
    expect(replacement.fonts).toEqual([...installed, fontB])
    expect(
      replacement.completed,
      'routing to B must not replay, cancel, or wait on the old request'
    ).toBe(false)
    expect(await requests.evaluate(({ originalRequest }) => originalRequest)).toEqual([
      ...installed,
      fontA
    ])
  } finally {
    await requests.dispose()
  }
  await driver.cli(['detach', id])
  expect(await listFonts()).toEqual(installed)
}

test.describe('packaged local modules', () => {
  test.use({ quirkyAppExtraArgs: ['--local-modules'] })

  test(
    'drains a live font request while the replacement worker serves new requests',
    { tag: '@beside-overrides' },
    async ({ electronApp, registerPostElectronShutdownCleanup }) => {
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
    }
  )

  test('updates a folder directory and styles across hidden desktop windows', async ({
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
    await test.step('Open the ordinary folder in desktop Files', async () => {
      await addNotesFolder(quirkyPage, data)
      await openExplorer(quirkyPage)
      await expect(noteRow(quirkyPage)).toBeVisible({ timeout: TIMEOUT })
      await expect(toolbarTitle(quirkyPage)).toHaveText(PROJECT)
    })

    const { page: popout } = await test.step('Open the installed local Dashboard popout', () =>
      openLocalDashboard(electronApp, quirkyPage))
    const firstDocuments = await Promise.all(
      [quirkyPage, popout].map((page) => page.evaluate(() => performance.timeOrigin))
    )
    const restoreApproval = await stubLocalModuleApproval(electronApp)
    try {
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

      await test.step('Discover new modules, then watch helper and asset saves', async () => {
        await writeFolderExplorerModules(source, 'new helper')
        await expect(toolbarTitle(quirkyPage)).toHaveText(`${PROJECT} · new helper`, {
          timeout: TIMEOUT
        })
        await expect(toolbarTitle(quirkyPage)).toHaveCSS('z-index', '31415')
        await expect(toolbarTitle(quirkyPage)).toHaveCSS(LINKED_PROPERTY, 'linked')
        await expectFolderIcon(quirkyPage, 12)
        await source.write(HELPER, folderLabelSource('helper saved again'))
        await expect(toolbarTitle(quirkyPage)).toHaveText(`${PROJECT} · helper saved again`, {
          timeout: TIMEOUT
        })
        await writeFolderIcon(source, 16)
        await expectFolderIcon(quirkyPage, 16)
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

      await test.step('Restore both installed versions without navigating any window', async () => {
        await driver.cli(['detach', directoryId])
        await expect(toolbarTitle(quirkyPage)).toHaveText(PROJECT, { timeout: TIMEOUT })
        await expect(toolbarTitle(quirkyPage)).toHaveCSS('z-index', 'auto')
        await expect(toolbarTitle(quirkyPage)).toHaveCSS(LINKED_PROPERTY, '')
        await expect(toolbarTitle(quirkyPage)).toHaveCSS('background-image', 'none')
        await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, 'second')
        await driver.cli(['detach', styleId])
        await expectConvergence(driver, ['index', 'popout', 'space'])
        for (const page of [quirkyPage, popout, space]) {
          await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, '')
        }
        expect(
          await Promise.all(
            [quirkyPage, popout, space].map((page) => page.evaluate(() => performance.timeOrigin))
          )
        ).toEqual([...firstDocuments, spaceDocument])
        await expectHidden(electronApp)
      })
    } finally {
      await restoreApproval()
    }
  })

  test('updates a folder directory and styles across hidden windows without reaching paired clients', async ({
    electronApp,
    registerPostElectronShutdownCleanup
  }, info) => {
    await runPairedWebLocalModulesTest({ electronApp, registerPostElectronShutdownCleanup }, info)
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
    await dismissObstructingNotifications(quirkyPage)
    const driver = await createLocalModulesProductDriver(electronApp, quirkyPage)
    const source = await createLocalModulesFolder([TOOLBAR])
    registerPostElectronShutdownCleanup(source.dispose)
    const local = await createLocalModulesFolder([])
    registerPostElectronShutdownCleanup(local.dispose)
    const older = await createLocalModulesFolder([])
    registerPostElectronShutdownCleanup(older.dispose)
    const localId = await addNotesFolder(quirkyPage, local)
    const remoteFile = 'old-server.md'
    const remoteFileText = 'Live from the released server'
    await older.write(`${OLDER_PROJECT}/${remoteFile}`, `# ${remoteFileText}\n`)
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
      expect(capabilityStatus.local).toContain(PLUGIN_CATALOG_V2_CAPABILITY)
      expect(capabilityStatus.remote?.length ?? 0).toBeGreaterThan(0)
      expect(capabilityStatus.remote).not.toContain(PLUGIN_CATALOG_V2_CAPABILITY)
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
        .getByRole('listbox', { name: 'Worktrees', exact: true })
        .getByRole('option')
        .filter({ has: quirkyPage.getByText(OLDER_PROJECT, { exact: true }) })
      const remoteId = await remoteWorkspace.getAttribute('data-worktree-id', { timeout: TIMEOUT })
      if (!remoteId) {
        throw new Error('The released server folder was not discovered')
      }
      await activateWorkspace(quirkyPage, remoteId)
      await openExplorer(quirkyPage)
      await expect(toolbarTitle(quirkyPage)).toHaveText(OLDER_PROJECT, { timeout: TIMEOUT })
      const remoteFileRow = fileRow(quirkyPage, remoteFile).filter({
        has: quirkyPage.getByText(remoteFile, { exact: true })
      })
      await expect(remoteFileRow).toBeVisible({ timeout: TIMEOUT })
      await expectConvergence(driver, ['index'])
      const { revision: stockRevision } = await driver.status()
      const marker = ' · requires new runtime'
      await source.write(
        TOOLBAR,
        `${titleEdit(source, `repoName + ${JSON.stringify(marker)}`)}\nexport const localModuleRequires = ${JSON.stringify([PLUGIN_CATALOG_V2_CAPABILITY])}\n`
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
          error: `Missing local module capabilities on runtime ${capabilityStatus.environmentId}: ${PLUGIN_CATALOG_V2_CAPABILITY}`
        })
      await expect(toolbarTitle(quirkyPage)).toHaveText(OLDER_PROJECT)
      await remoteFileRow.dblclick({ timeout: TIMEOUT })
      const editor = await waitForRichMarkdownEditor(quirkyPage)
      await expect(quirkyPage.locator('.editor-header-path-file')).toHaveText(remoteFile)
      await expect(editor).toContainText(remoteFileText, { timeout: TIMEOUT })

      // The released server remains the default for new projects. The active workspace's
      // local owner must be enough to reconcile the same revision without rebuilding it.
      await activateWorkspace(quirkyPage, localId)
      await openExplorer(quirkyPage)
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

test(
  'protects unsaved work on mode change, then resets natively and recovers a crashed local renderer to stock',
  {
    tag: '@beside-overrides'
  },
  async ({ electronApp, registerPostElectronShutdownCleanup }, info) => {
    test.setTimeout(240_000)
    const quirkyPage = await electronApp.firstWindow({ timeout: TIMEOUT })
    const stockUrl = await expectPackagedEntry(electronApp, quirkyPage, 'index.html')
    const localUrl = new URL('local-index.html', stockUrl).href
    await quirkyPage.waitForLoadState('load', { timeout: TIMEOUT })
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
        const terminalTab = quirkyPage.getByTestId('sortable-tab')
        await expect(terminalTab).toHaveCount(1, { timeout: TIMEOUT })
        await terminalTab.hover({ timeout: TIMEOUT })
        await terminalTab
          .getByRole('button', { name: /^Close tab .+$/ })
          .click({ timeout: TIMEOUT })
        const confirmation = quirkyPage.getByRole('dialog', {
          name: 'Stop running command?',
          exact: true
        })
        // A modal hides the close button from role queries before the underlying tab is removed.
        await expect
          .poll(async () => (await confirmation.isVisible()) || (await terminalTab.count()) === 0, {
            timeout: TIMEOUT,
            message: 'the terminal tab should close or present its running-command confirmation'
          })
          .toBe(true)
        if (await confirmation.isVisible()) {
          await confirmation
            .getByRole('button', { name: 'Stop and Close', exact: true })
            .click({ timeout: TIMEOUT })
        }
        await expect(confirmation).toBeHidden({ timeout: TIMEOUT })
        await expect(terminalTab).toHaveCount(0, { timeout: TIMEOUT })
        await expect.poll(hasLiveTerminal, { timeout: TIMEOUT }).toBe(false)
        await expectNotesEditor(quirkyPage, NOTE_TEXT)
      })

      await test.step('Veto switching with a dirty note and preserve the draft', async () => {
        await expect(editor).toBeEditable({ timeout: TIMEOUT })
        await editor.getByText(NOTE_TEXT, { exact: true }).click({ timeout: TIMEOUT })
        await editor.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End', {
          timeout: TIMEOUT
        })
        await quirkyPage.keyboard.insertText(draft)
        await expect(editor).toContainText(savedText, { timeout: TIMEOUT })
        await expect(dirtyNote).toHaveCount(1, { timeout: TIMEOUT })

        const blocked = await driver.command({ action: 'mode', enabled: true })
        expect(blocked.status.enabled).toBe(false)
        expect(blocked.status.error).toContain('unsaved editor changes')
        expect(blocked.status.error).not.toContain('Park or close live terminals')
        expect(await dialogs.evaluate(({ requests }) => requests)).toEqual([])
        expect(await quirkyPage.evaluate(() => performance.timeOrigin)).toBe(document)
        await expectNotesEditor(quirkyPage, savedText)
        await expect(dirtyNote).toHaveCount(1, { timeout: TIMEOUT })
        expect(await readFile(notePath, 'utf8')).toBe(`${NOTE_TEXT}\n`)
      })

      await test.step('Save the note, then cancel the native enable prompt', async () => {
        await editor.press('ControlOrMeta+s', { timeout: TIMEOUT })
        await expect
          .poll(() => readFile(notePath, 'utf8'), { timeout: TIMEOUT })
          .toContain(savedText)
        await expect(noteTab).toBeVisible({ timeout: TIMEOUT })
        await expect(dirtyNote).toHaveCount(0, { timeout: TIMEOUT })
        const canceled = await driver.command({ action: 'mode', enabled: true })
        expect(canceled.status.enabled).toBe(false)
        expect(canceled.status.error).toContain('switch was canceled')
        expect(await dialogs.evaluate(({ requests }) => requests)).toEqual([
          'Enable Local Modules?'
        ])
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
        await quirkyPage.waitForLoadState('load', { timeout: TIMEOUT })
        await expectNotesEditor(quirkyPage, savedText)
        await expect
          .poll(() => driver.status(), { timeout: TIMEOUT })
          .toMatchObject({
            enabled: false,
            bindings: []
          })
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

    const { page: sibling, url: siblingUrl } =
      await test.step('Open a local Dashboard sibling', () =>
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
          if (crashed) {
            loaded = contents.getURL()
          }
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
        await expect
          .poll(async () => (await driver.cli(['status'])).status, { timeout: TIMEOUT })
          .toMatchObject({ enabled: false, bindings: [] })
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
  }
)
