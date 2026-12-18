import { runProcess } from '@quirky/process-host'
import { constants } from 'node:fs'
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { LocalModuleBindingStatus } from '../../src/shared/local-modules/control'
import {
  measureWatchedSave,
  sampleMemory,
  sampleResources,
  snapshotHeap,
  type ResourceSample
} from './helpers/local-modules-measurements'
import {
  ALPHA,
  appliedIndex,
  BETA,
  BOARD,
  boardFilter,
  clickSwitchOnce,
  editSource,
  markers,
  MODULES,
  observeStableMarker,
  openLiveQuery,
  processIdentity,
  proveHelperGraph,
  ROOTS,
  settledStatus,
  SHORTCUTS_HEADING_SELECTOR,
  SHORTCUTS_SECTION,
  SHORTCUTS_TITLE,
  SIDEBAR,
  switchRow,
  terminalIdentity,
  terminalPane,
  TIMEOUT,
  writeSource,
  type AcceptCommand,
  type NestedProofFiles,
  type Root
} from './helpers/local-modules-nested-proof'
import {
  createLocalModulesProductDriver,
  stubLocalModuleApproval,
  type RestoreLocalModuleApproval
} from './helpers/local-modules-product-driver'
import { addLocalModulesProjects, replaceLocalModuleSource } from './helpers/local-modules-project'
import { expect, test as appTest } from './helpers/quirky-app'
import { worktreeRowSurface } from './worktree-row-locators'

const STRESS_ROOTS = ['A', 'B'] as const
const PROTECTED_STORE = 'src/renderer/src/store/index.ts'
const STORE_DEPENDENCY = 'src/renderer/src/lib/http-link-in-group-availability.ts'
const reportDirectory = process.env.QUIRKY_LAB_REPORT_DIR

type StressRoot = (typeof STRESS_ROOTS)[number]
type Sample = {
  phase: 'warmup' | 'alternating' | 'burst' | 'stress'
  marker: string
  root: StressRoot
  writeAt: number
  matchedAt: number
  observedAt: number
  saveToPaintMs: number
  bindingRevision: number
  windowRevision: number
  compileMs: number
  deliveryMs: number
  commitMs: number
}
type Report = {
  sourceSha?: string
  runtime?: unknown
  timings: Sample[]
  burstMs: number[]
  events: { label: string; at: number; value?: unknown }[]
  resources: { swap: number; sample: ResourceSample }[]
  memory: unknown[]
  errors: string[]
}
type Proof = NestedProofFiles & {
  executable: string
  projects: { path: string; displayName: string }[]
  report: Report
}

async function git(args: string[], cwd = process.cwd()): Promise<string> {
  const result = await runProcess({ program: 'git', args, cwd, timeoutMs: 45_000 })
  expect(result.code, `git ${args.join(' ')}: ${result.stderr}`).toBe(0)
  return result.stdout.trim()
}

const test = appTest.extend<{ proof: Proof }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright requires destructured fixture dependencies.
  proof: async ({}, provide, testInfo) => {
    if (!reportDirectory) {
      throw new Error('QUIRKY_LAB_REPORT_DIR is required for packaged local modules qualification')
    }
    const artifacts = resolve(reportDirectory, 'nested-overrides')
    await mkdir(artifacts, { recursive: true })
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-local-modules-')))
    const report: Report = {
      timings: [],
      burstMs: [],
      events: [],
      resources: [],
      memory: [],
      errors: []
    }
    const created: string[] = []
    const cleanupErrors: unknown[] = []
    try {
      expect(process.env.GITHUB_ACTIONS, 'packaged qualification runs in CI').toBe('true')
      expect(process.platform, 'the proof must use the macOS package').toBe('darwin')
      const executable = process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE
      if (!executable) {
        throw new Error('QUIRKY_E2E_PACKAGED_EXECUTABLE is required; refusing a development launch')
      }
      await access(executable, constants.X_OK)
      report.sourceSha = await git(['rev-parse', 'HEAD'])
      const source: Record<Root, string> = { A: '', B: '', C: '' }
      for (const root of ROOTS) {
        const checkout = join(directory, root)
        await git([
          '-c',
          'core.hooksPath=/dev/null',
          'worktree',
          'add',
          '--detach',
          checkout,
          report.sourceSha
        ])
        created.push(checkout)
        source[root] = await readFile(join(checkout, MODULES[root]), 'utf8')
        const header = join(checkout, SIDEBAR, 'WorkspaceKanbanDrawerHeader.tsx')
        const heading = "                'Workspace board'\n              )}"
        const unselected = replaceLocalModuleSource(
          await readFile(header, 'utf8'),
          heading,
          `${heading}{' UNSELECTED-${root}'}`
        )
        await writeFile(
          header,
          `${unselected}\nexport const unboundFromCheckout = 'UNSELECTED-${root}'\n`
        )
      }
      const projects = [ALPHA, BETA].map((displayName, index) => ({
        path: join(directory, `project-${index}`),
        displayName
      }))
      for (const project of projects) {
        await git(['init', '-b', 'main', project.path])
        await git(
          [
            '-c',
            'user.name=E2E',
            '-c',
            'user.email=e2e@test.local',
            'commit',
            '--allow-empty',
            '-m',
            'Seed project'
          ],
          project.path
        )
      }
      await provide({ directory, artifacts, executable, projects, source, report })
    } finally {
      for (const checkout of created) {
        try {
          await git(['worktree', 'remove', '--force', checkout])
        } catch (error) {
          cleanupErrors.push(error)
        }
      }
      await rm(directory, { recursive: true, force: true }).catch((error) =>
        cleanupErrors.push(error)
      )
      report.errors.push(
        ...testInfo.errors.map((error) => error.stack ?? error.message ?? String(error))
      )
      report.errors.push(...cleanupErrors.map(String))
      await writeFile(join(artifacts, 'nested-proof.json'), `${JSON.stringify(report, null, 2)}\n`)
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, 'Local modules proof cleanup failed')
    }
  },
  quirkyAppExtraArgs: async ({ proof }, provide) => {
    // Validate the packaged fixture before Electron can fall back to a development launch.
    void proof
    await provide(['--local-modules'])
  }
})

test.use({ seedTestRepo: false })

// Ordinary runs do not discover this macOS-only proof. Qualification supplies and requires its report.
if (reportDirectory !== undefined) {
  test.describe.configure({ timeout: 12 * 60_000 })
  test('preserves a live packaged workspace while independently swapping real nested modules', async ({
    proof,
    electronApp
  }) => {
    const { report } = proof
    const log = (label: string, value?: unknown): void => {
      report.events.push({ label, at: performance.now(), value })
    }
    const child = electronApp.process()
    child.stdout?.on('data', (chunk) => log('main.stdout', String(chunk)))
    child.stderr?.on('data', (chunk) => log('main.stderr', String(chunk)))
    const page = await electronApp.firstWindow({ timeout: 25_000 })
    const navigations: string[] = []
    const rendererErrors: string[] = []
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        navigations.push(frame.url())
        log('main-frame-navigation', frame.url())
      }
    })
    page.on('pageerror', (error) => {
      rendererErrors.push(error.stack ?? error.message)
      log('pageerror', error.stack ?? error.message)
    })
    page.on('crash', () => {
      rendererErrors.push('Renderer crashed')
      log('renderer-crash')
    })
    page.on('console', (message) => {
      if (message.type() === 'warning' || message.type() === 'error') {
        log(`console.${message.type()}`, { text: message.text(), location: message.location() })
      }
    })
    const screenshot = (name: string) =>
      page.screenshot({ path: join(proof.artifacts, `${name}.png`), timeout: 5_000 })
    let restoreApproval: RestoreLocalModuleApproval | undefined
    try {
      await page.waitForLoadState('domcontentloaded', { timeout: TIMEOUT })
      const packaged = await electronApp.evaluate(({ app }) => ({
        isPackaged: app.isPackaged,
        appPath: app.getAppPath(),
        executable: process.execPath,
        electron: process.versions.electron,
        userData: app.getPath('userData')
      }))
      report.runtime = packaged
      log('initial-document', page.url())
      expect(packaged.isPackaged).toBe(true)
      expect(packaged.appPath).toBe(join(dirname(packaged.executable), '../Resources/app.asar'))
      expect(await realpath(packaged.executable)).toBe(await realpath(proof.executable))
      expect(fileURLToPath(page.url())).toBe(
        join(packaged.appPath, 'out/renderer/local-index.html')
      )

      const win = await electronApp.browserWindow(page)
      const rendererPid = await win.evaluate((window) => window.webContents.getOSProcessId())
      expect(rendererPid).toBeGreaterThan(0)
      expect(await win.evaluate((window) => window.isVisible())).toBe(false)
      const documentHandle = await page.evaluateHandle(() => window.document)
      const initialNavigations = navigations.length
      const boardButton = page.getByRole('button', { name: BOARD, exact: true })
      await expect(page.locator('[data-sidebar-header-actions]')).toBeVisible({ timeout: TIMEOUT })
      const [primary, secondary] = await addLocalModulesProjects(page, proof.projects)
      if (!primary || !secondary || primary === secondary) {
        throw new Error('Expected two distinct seeded workspaces')
      }
      await worktreeRowSurface(page, primary).click({ timeout: TIMEOUT })
      const terminal = await terminalIdentity(page, join(proof.directory, 'terminal-before'))
      log('baseline-identities', { rendererPid, terminal })
      const checkDocumentIdentity = async (): Promise<void> => {
        expect(
          navigations.slice(initialNavigations),
          'no main-frame navigation after startup'
        ).toEqual([])
        expect(rendererErrors, 'uncaught renderer errors').toEqual([])
        expect(await documentHandle.evaluate((original) => original === window.document)).toBe(true)
        expect(await win.evaluate((window) => window.webContents.getOSProcessId())).toBe(
          rendererPid
        )
      }
      const checkIdentities = async (): Promise<void> => {
        await checkDocumentIdentity()
        expect(await terminalPane(page).getAttribute('data-pty-id', { timeout: TIMEOUT })).toBe(
          terminal.ptyId
        )
        expect(await processIdentity(terminal.pid)).toBe(terminal.process)
      }

      await boardButton.click({ timeout: TIMEOUT })
      let query = await openLiveQuery(page)
      await markers(page, query)
      log('baseline-query', query.baseline)
      await screenshot('01-baseline')
      const cdp = await page.context().newCDPSession(page)
      const baseline = await sampleMemory(page, electronApp, cdp, 'installed')
      report.memory.push(baseline)

      const driver = await createLocalModulesProductDriver(electronApp, page)
      restoreApproval = await stubLocalModuleApproval(electronApp)
      const initialStatus = await driver.cli(['status'])
      expect(initialStatus.status).toMatchObject({ enabled: true, available: true, bindings: [] })
      expect((await driver.status()).instance).toBe(initialStatus.status.instance)
      const accept: AcceptCommand = async (label, pending) => {
        const result = await pending
        log(label, result)
        expect(result.status.error, `${label} must be accepted`).toBeUndefined()
        return result
      }
      const bindingIds = new Map<Root, string>()
      const bindingId = (root: Root): string => {
        const id = bindingIds.get(root)
        if (!id) {
          throw new Error(`No binding for checkout ${root}`)
        }
        return id
      }
      const attach = async (root: Root, marker: string): Promise<void> => {
        await writeSource(proof, root, editSource(proof, root, marker))
        const checkout = join(proof.directory, root)
        const { bindingId: id } = await accept(
          `attach ${marker} from ${checkout}`,
          driver.cli(['attach', '--root', checkout, MODULES[root]], checkout)
        )
        if (!id) {
          throw new Error(`Attach returned no binding for ${MODULES[root]}`)
        }
        bindingIds.set(root, id)
        await expect
          .poll(async () => (await driver.status()).bindings.find((binding) => binding.id === id), {
            timeout: TIMEOUT
          })
          .toMatchObject({ root: checkout, moduleIds: [MODULES[root]], state: 'active' })
      }
      const save = (root: Root, marker: string) =>
        writeSource(proof, root, editSource(proof, root, marker))
      const saveVisible = async (root: Root, marker: string): Promise<void> => {
        const timing = await measureWatchedSave(
          marker,
          observeStableMarker(page, root, marker),
          save(root, marker)
        )
        log(`watched save ${marker}`, timing)
      }
      const detach = async (root: Root): Promise<void> => {
        await accept(`detach ${root}`, driver.command({ action: 'detach', id: bindingId(root) }))
        bindingIds.delete(root)
      }
      const watchDiagnostic = async (
        root: Root,
        cause: RegExp
      ): Promise<LocalModuleBindingStatus> => {
        let failed: LocalModuleBindingStatus | undefined
        await expect
          .poll(
            async () => {
              failed = (await driver.status()).bindings.find(({ id }) => id === bindingId(root))
              return JSON.stringify(failed?.diagnostics ?? [])
            },
            { timeout: TIMEOUT, message: `watched edit of ${MODULES[root]} must be rejected` }
          )
          .toMatch(cause)
        if (!failed) {
          throw new Error(`Error did not identify any binding for ${MODULES[root]}`)
        }
        expect(JSON.stringify(failed.diagnostics)).toContain(MODULES[root])
        log(`rejected edit ${root}`, failed)
        return failed
      }

      const { board, trigger, menu } = boardFilter(page)
      const closeBoard = async (): Promise<void> => {
        await board.getByRole('button', { name: 'Close', exact: true }).click({ timeout: TIMEOUT })
        await expect(board).toBeHidden({ timeout: TIMEOUT })
      }
      await attach('A', 'A1')
      await markers(page, query, 'A1')
      await attach('B', 'B1')
      await markers(page, query, 'A1', 'B1')
      await screenshot('02-parent-and-child')

      const checkedFromBoard = await clickSwitchOnce(switchRow(menu, 'B1'))
      await query.close()
      await closeBoard()
      const optionsTrigger = page.locator('[data-view-menu-trigger="filter"]')
      await optionsTrigger.click({ timeout: TIMEOUT })
      const options = page.getByRole('menu')
      const optionsRow = switchRow(options, 'B1')
      await expect(optionsRow).toHaveAttribute('aria-checked', checkedFromBoard, {
        timeout: TIMEOUT
      })
      const resetFromOptions = await clickSwitchOnce(optionsRow)
      await screenshot('03-workspace-options')
      await optionsTrigger.click({ timeout: TIMEOUT })
      await expect(options).toBeHidden({ timeout: TIMEOUT })
      await boardButton.click({ timeout: TIMEOUT })
      query = await openLiveQuery(page)
      await markers(page, query, 'A1', 'B1')
      await expect(switchRow(menu, 'B1')).toHaveAttribute('aria-checked', resetFromOptions)

      // Settings has not been opened. C must use the latest approved bytes on its first lazy load.
      const settingsShell = page.locator('.settings-view-shell')
      const shortcutsPane = page.locator(SHORTCUTS_SECTION)
      await expect(settingsShell).not.toBeAttached({ timeout: TIMEOUT })
      await expect(shortcutsPane).not.toBeAttached({ timeout: TIMEOUT })
      await attach('C', 'C1')
      const c1Revision = (await settledStatus(driver)).bindings.find(
        ({ id }) => id === bindingId('C')
      )?.activeRevision
      if (c1Revision === undefined) {
        throw new Error('C1 was not published before the first Settings load')
      }
      const c2Write = save('C', 'C2')
      await c2Write
      await expect
        .poll(
          async () =>
            (await driver.status()).bindings.find(({ id }) => id === bindingId('C'))
              ?.activeRevision,
          { timeout: TIMEOUT }
        )
        .toBeGreaterThan(c1Revision)
      const allAttached = await settledStatus(driver)
      expect(allAttached.bindings.map(({ id }) => id).sort()).toEqual(ROOTS.map(bindingId).sort())
      log('C2 acknowledged before first Settings open', {
        revision: allAttached.revision,
        binding: allAttached.bindings.find(({ id }) => id === bindingId('C'))
      })
      await markers(page, query, 'A1', 'B1')
      await query.close()
      await closeBoard()
      const settingsQuery = shortcutsPane.getByPlaceholder('Search command or keys', {
        exact: true
      })
      const closeSettingsButton = page.getByRole('button', { name: 'Close settings', exact: true })
      const openShortcuts = async (): Promise<void> => {
        await page.getByRole('button', { name: /^(Help|Account)$/ }).click({ timeout: TIMEOUT })
        await page.getByRole('menuitem', { name: SHORTCUTS_TITLE, exact: true }).click({
          timeout: TIMEOUT
        })
        await expect(closeSettingsButton, 'the shortcut menu item opens Settings').toBeVisible({
          timeout: TIMEOUT
        })
        await expect(
          shortcutsPane.getByRole('heading', { name: 'Shortcuts', level: 2, exact: true }),
          'Settings opens on the Shortcuts section'
        ).toBeVisible({ timeout: TIMEOUT })
        await expect(settingsQuery, 'the Shortcuts pane mounts its own search field').toBeVisible({
          timeout: TIMEOUT
        })
      }
      const closeShortcuts = async (): Promise<void> => {
        await closeSettingsButton.click({ timeout: TIMEOUT })
        await expect(shortcutsPane).not.toBeAttached({ timeout: TIMEOUT })
      }
      const firstShortcutsRender = await page.evaluateHandle(
        ({ selector, title }) => {
          const headings = new Set<string>()
          const recordVisibleHeadings = (): void => {
            for (const heading of document.querySelectorAll(selector)) {
              const text = heading.textContent?.trim()
              if (
                (text === title || text?.startsWith(`${title} `)) &&
                heading.getClientRects().length > 0 &&
                getComputedStyle(heading).visibility === 'visible'
              ) {
                headings.add(text)
              }
            }
          }
          const monitor = new MutationObserver(recordVisibleHeadings)
          monitor.observe(document.body, {
            attributes: true,
            attributeFilter: ['class', 'hidden', 'style'],
            childList: true,
            characterData: true,
            subtree: true
          })
          recordVisibleHeadings()
          return { headings, monitor }
        },
        { selector: SHORTCUTS_HEADING_SELECTOR, title: SHORTCUTS_TITLE }
      )
      try {
        await openShortcuts()
        log(
          'first Shortcuts paint',
          await measureWatchedSave('C2', observeStableMarker(page, 'C', 'C2'), c2Write)
        )
        expect(
          await firstShortcutsRender.evaluate(({ headings }) => [...headings]),
          'only the latest approved heading should render on first open'
        ).toEqual([`${SHORTCUTS_TITLE} C2`])
      } catch (error) {
        const details = await firstShortcutsRender
          .evaluate(
            ({ headings }, selector) => ({
              observedHeadings: [...headings],
              settingsMounted: Boolean(document.querySelector('.settings-view-shell')),
              settingsTitle: document
                .querySelector('.settings-view-shell header [aria-current="page"]')
                ?.textContent?.trim(),
              mountedSections: Array.from(
                document.querySelectorAll('[data-settings-section]'),
                (section) => section.getAttribute('data-settings-section')
              ),
              shortcutHeadings: Array.from(document.querySelectorAll(selector), (heading) =>
                heading.textContent?.trim()
              )
            }),
            SHORTCUTS_HEADING_SELECTOR
          )
          .catch((diagnosticError) => ({ error: String(diagnosticError) }))
        log('first Shortcuts open diagnosis', { url: page.url(), ...details })
        throw error
      } finally {
        await firstShortcutsRender.evaluate(({ monitor }) => monitor.disconnect())
        await firstShortcutsRender.dispose()
      }
      const matchingShortcut = shortcutsPane.getByText('Go to File', { exact: true })
      const excludedShortcut = shortcutsPane.getByText('Force Reload', { exact: true })
      const shortcutQuery = 'go to'
      const checkShortcutQuery = async (): Promise<void> => {
        await expect(settingsQuery).toHaveValue(shortcutQuery, { timeout: TIMEOUT })
        await expect(matchingShortcut).toBeVisible({ timeout: TIMEOUT })
        await expect(excludedShortcut).toBeHidden({ timeout: TIMEOUT })
      }
      await expect(excludedShortcut).toBeVisible({ timeout: TIMEOUT })
      await settingsQuery.fill(shortcutQuery, { timeout: TIMEOUT })
      await checkShortcutQuery()
      await expect(settingsQuery).toBeFocused({ timeout: TIMEOUT })
      const settingsInput = await settingsQuery.elementHandle({ timeout: TIMEOUT })
      try {
        await saveVisible('C', 'C3')
        expect(
          await settingsQuery.evaluate(
            (input, original) => ({
              same: input === original,
              connected: input.isConnected,
              focused: document.activeElement === input
            }),
            settingsInput
          ),
          'C3 must preserve the mounted, focused Shortcuts search field'
        ).toEqual({ same: true, connected: true, focused: true })
        await checkShortcutQuery()
        await checkDocumentIdentity()
        await screenshot('03b-third-worktree')
      } finally {
        await settingsInput.dispose()
      }
      await closeShortcuts()
      await boardButton.click({ timeout: TIMEOUT })
      query = await openLiveQuery(page)
      await markers(page, query, 'A1', 'B1')
      await checkIdentities()

      // A2 may be coalesced. The coordinator's unit test orders stale completions; no build
      // delays or manual submissions are available to this installed product proof.
      const a3Observation = observeStableMarker(page, 'A', 'A3')
      const b2Observation = observeStableMarker(page, 'B', 'B2')
      const a2Write = save('A', 'A2')
      const b2Write = save('B', 'B2')
      const a3Write = Promise.all([a2Write, b2Write]).then(() => save('A', 'A3'))
      await Promise.all([
        measureWatchedSave('A3', a3Observation, a3Write).then(() => query.check()),
        measureWatchedSave('B2', b2Observation, b2Write).then(() => query.check())
      ])
      await settledStatus(driver)
      await markers(page, query, 'A3', 'B2')
      const filterName = await trigger.getAttribute('aria-label')
      await clickSwitchOnce(switchRow(menu, 'B2'))
      await expect(trigger).not.toHaveAttribute('aria-label', filterName ?? '', {
        timeout: TIMEOUT
      })
      await clickSwitchOnce(switchRow(menu, 'B2'))
      await expect(trigger).toHaveAttribute('aria-label', filterName ?? '', { timeout: TIMEOUT })
      await query.refocus()
      await markers(page, query, 'A3', 'B2')
      await checkIdentities()

      await Promise.all([
        saveVisible('B', 'B3'),
        writeSource(proof, 'A', `${editSource(proof, 'A', 'BROKEN')}\nconst =\n`)
      ])
      await watchDiagnostic('A', /syntax|expected|unexpected/i)
      await markers(page, query, 'A3', 'B3')
      await screenshot('04-parent-broken-child-updated')
      await saveVisible('A', 'A4')
      await markers(page, query, 'A4', 'B3')
      await accept('rollback B', driver.command({ action: 'rollback', id: bindingId('B') }))
      await markers(page, query, 'A4', 'B2')
      expect((await driver.status()).bindings.find(({ id }) => id === bindingId('B'))?.state).toBe(
        'paused'
      )
      await detach('A')
      await markers(page, query, undefined, 'B2')
      await screenshot('05-parent-detached')
      await detach('B')
      await markers(page, query)
      await checkIdentities()

      await attach('B', 'B1')
      await markers(page, query, undefined, 'B1')
      await attach('A', 'A1')
      await markers(page, query, 'A1', 'B1')
      await detach('B')
      await markers(page, query, 'A1')
      await detach('A')
      await markers(page, query)
      await checkIdentities()

      await attach('A', 'A1')
      await attach('B', 'B1')
      await markers(page, query, 'A1', 'B1')
      const aCheckout = join(proof.directory, 'A')
      await save('A', 'A-source-lost')
      await rename(aCheckout, `${aCheckout}-moved`)
      try {
        await expect
          .poll(
            async () => {
              const lost = (await driver.status()).bindings.find(({ id }) => id === bindingId('A'))
              return lost === undefined || lost.state === 'error'
            },
            { timeout: TIMEOUT, message: 'losing A must stop its binding' }
          )
          .toBe(true)
        await markers(page, query, undefined, 'B1')
      } finally {
        await rename(`${aCheckout}-moved`, aCheckout)
      }
      await saveVisible('B', 'B-after-source-loss')
      await markers(page, query, undefined, 'B-after-source-loss')
      if ((await driver.status()).bindings.some(({ id }) => id === bindingId('A'))) {
        await detach('A')
      }
      await attach('A', 'A1')
      await markers(page, query, 'A1', 'B-after-source-loss')
      await saveVisible('B', 'B1')
      await markers(page, query, 'A1', 'B1')

      const overlap = {
        action: 'preview',
        root: join(proof.directory, 'B'),
        selection: MODULES.A
      } as const
      const preview = await driver.command(overlap)
      expect(preview.preview?.conflicts).toContainEqual({
        bindingId: bindingId('A'),
        moduleId: MODULES.A
      })
      const conflict = await driver.command({ ...overlap, action: 'attach' })
      log('reject overlapping source claims', conflict)
      expect(conflict.status.error).toContain(MODULES.A)
      expect(conflict.status.error).toContain(bindingId('A'))

      const dependency = join(aCheckout, STORE_DEPENDENCY)
      await writeFile(
        dependency,
        replaceLocalModuleSource(
          await readFile(dependency, 'utf8'),
          "selection.status === 'ready' && selection.match !== null",
          "selection.status === 'ready' && selection.match === null"
        )
      )
      const protectedRoot = await driver.command({
        action: 'attach',
        root: aCheckout,
        selection: STORE_DEPENDENCY
      })
      log('stage store initialization importer chain', protectedRoot)
      // a change that reaches store creation is staged for an explicit window reload, never applied live
      expect(protectedRoot.status.error).toBeUndefined()
      expect(JSON.stringify(protectedRoot)).toContain(STORE_DEPENDENCY)
      expect(JSON.stringify(protectedRoot)).toContain(PROTECTED_STORE)
      const protectedBindingId = protectedRoot.bindingId
      if (!protectedBindingId) {
        throw new Error('Staged STORE_DEPENDENCY attach returned no bindingId')
      }
      const protectedBinding = protectedRoot.status.bindings.find(
        ({ id }) => id === protectedBindingId
      )
      expect(protectedBinding?.plan?.action).toBe('reload-windows')
      expect(protectedBinding?.plan?.automatic).toBe(false)
      expect(protectedBinding?.activeRevision).toBeUndefined()
      await accept(
        'detach staged STORE_DEPENDENCY binding',
        driver.command({ action: 'detach', id: protectedBindingId })
      )
      expect((await driver.status()).bindings.some(({ id }) => id === protectedBindingId)).toBe(
        false
      )

      const childWithImport = (name: string, from: string): string =>
        `import { ${name} } from '${from}'\n${replaceLocalModuleSource(
          editSource(proof, 'B', 'UNBOUND'),
          '{label}',
          `{label}{String(${name})}`
        )}`
      await writeSource(proof, 'B', childWithImport('notInThisHost', 'react'))
      await watchDiagnostic('B', /notInThisHost/)
      await markers(page, query, 'A1', 'B1')
      await writeSource(
        proof,
        'B',
        childWithImport('unboundFromCheckout', './WorkspaceKanbanDrawerHeader')
      )
      await watchDiagnostic('B', /unboundFromCheckout/)
      await markers(page, query, 'A1', 'B1')
      await saveVisible('B', 'B-recovered')
      await saveVisible('B', 'B1')
      await writeSource(
        proof,
        'A',
        replaceLocalModuleSource(
          editSource(proof, 'A', 'INCOMPATIBLE'),
          '  const [open, setOpen]',
          '  useState(0)\n  const [open, setOpen]'
        )
      )
      const incompatible = await watchDiagnostic('A', /hook signature/i)
      expect(incompatible.state).toBe('paused')
      await settledStatus(driver)
      await markers(page, query, 'A1', 'B1')
      // A renderer-rejected edit is quarantined. Resume after correcting the file, not by reattaching.
      const recoveryObservation = observeStableMarker(page, 'A', 'A-recovered')
      const recoveryWrite = save('A', 'A-recovered')
      await Promise.all([
        measureWatchedSave('A-recovered', recoveryObservation, recoveryWrite),
        recoveryWrite.then(() =>
          accept(
            'resume A after a quarantined edit',
            driver.command({ action: 'resume', id: bindingId('A') })
          )
        )
      ])
      await markers(page, query, 'A-recovered', 'B1')
      await saveVisible('A', 'A1')
      await proveHelperGraph(page, cdp, proof, driver, accept, query)
      await checkIdentities()

      const measuredSave = async (
        root: StressRoot,
        marker: string,
        phase: Sample['phase'],
        swap?: number
      ): Promise<Sample> => {
        const timing = await measureWatchedSave(
          marker,
          observeStableMarker(page, root, marker),
          save(root, marker)
        )
        const [status, resources] = await Promise.all([
          settledStatus(driver),
          swap === undefined ? undefined : sampleResources(page, cdp),
          query.check()
        ])
        const binding = status.bindings.find((entry) => entry.id === bindingId(root))
        const index = appliedIndex(status)
        const { compileMs, commitMs } = binding?.timing ?? {}
        const deliveryMs = index?.timing?.deliveryMs
        if (
          binding?.activeRevision === undefined ||
          index?.activeRevision === undefined ||
          compileMs === undefined ||
          commitMs === undefined ||
          deliveryMs === undefined
        ) {
          throw new Error(`Product status omitted revision or timing for ${marker}`)
        }
        const sample = {
          root,
          marker,
          phase,
          ...timing,
          saveToPaintMs: timing.observedAt - timing.writeAt,
          bindingRevision: binding.activeRevision,
          windowRevision: index.activeRevision,
          compileMs,
          deliveryMs,
          commitMs
        }
        report.timings.push(sample)
        if (swap !== undefined && resources) {
          report.resources.push({ swap, sample: resources })
        }
        return sample
      }
      for (let i = 0; i < 10; i++) {
        const root = STRESS_ROOTS[i % 2]
        await measuredSave(root, `${root}-warm-${i}`, 'warmup')
      }
      let swaps = 0
      const checkpoint = async () => {
        const sample = await sampleMemory(page, electronApp, cdp, swaps)
        report.memory.push(sample)
        await checkIdentities()
        return sample
      }
      const heap100 = join(proof.directory, 'swaps-100.heapsnapshot')
      for (let i = 0; i < 100; i++) {
        const root = STRESS_ROOTS[i % 2]
        await measuredSave(root, `${root}-swap-${++swaps}`, 'alternating', swaps)
      }
      const at100 = await checkpoint()
      await snapshotHeap(cdp, heap100)
      for (let burst = 0; burst < 20; burst++) {
        const pair = await Promise.all([
          measuredSave('A', `A-swap-${++swaps}`, 'burst', swaps),
          measuredSave('B', `B-swap-${++swaps}`, 'burst', swaps)
        ])
        await markers(page, query, pair[0].marker, pair[1].marker)
        report.burstMs.push(
          Math.max(...pair.map((sample) => sample.observedAt)) -
            Math.min(...pair.map((sample) => sample.writeAt))
        )
      }
      while (swaps < 500) {
        const root = STRESS_ROOTS[swaps % 2]
        await measuredSave(root, `${root}-swap-${++swaps}`, 'stress', swaps)
        if (swaps < 500 && swaps % 100 === 0) {
          await checkpoint()
        }
      }
      const at500 = await checkpoint()
      const heapGrowth = at500.heap.usedSize / at100.heap.usedSize - 1
      log('heap-growth-100-to-500', heapGrowth)
      if (heapGrowth > 0.1) {
        await copyFile(heap100, join(proof.artifacts, 'swaps-100.heapsnapshot'))
        await snapshotHeap(cdp, join(proof.artifacts, 'swaps-500.heapsnapshot'))
      }
      await detach('B')
      await markers(page, query, 'A-swap-499')
      await detach('A')
      await markers(page, query)
      expect((await settledStatus(driver)).bindings).toMatchObject([
        { id: bindingId('C'), state: 'active', moduleIds: [MODULES.C] }
      ])
      await detach('C')
      await markers(page, query)
      await screenshot('06-installed-restored')
      const restored = await sampleMemory(page, electronApp, cdp, 'restored')
      report.memory.push(restored)
      await clickSwitchOnce(switchRow(menu))
      await clickSwitchOnce(switchRow(menu))
      await query.refocus()
      await markers(page, query)
      await checkIdentities()
      await query.close()
      await closeBoard()
      await openShortcuts()
      await expect(
        shortcutsPane.getByRole('heading', { name: SHORTCUTS_TITLE, level: 3, exact: true })
      ).toBeVisible({ timeout: TIMEOUT })
      await expect(
        shortcutsPane.getByRole('heading', { name: `${SHORTCUTS_TITLE} C3`, level: 3, exact: true })
      ).toHaveCount(0)
      await closeShortcuts()
      expect(await terminalIdentity(page, join(proof.directory, 'terminal-after'))).toEqual(
        terminal
      )
      await checkIdentities()
      await documentHandle.dispose()
      await cdp.detach()

      const alternating = report.timings
        .filter(({ phase }) => phase === 'alternating')
        .map(({ saveToPaintMs }) => saveToPaintMs)
        .sort((a, b) => a - b)
      const p95 = alternating[Math.ceil(alternating.length * 0.95) - 1]
      const slowestBurst = Math.max(...report.burstMs)
      log('performance-gates', { p95, slowestBurst, swaps })
      expect(alternating).toHaveLength(100)
      expect(report.timings).toHaveLength(510)
      expect(report.burstMs).toHaveLength(20)
      expect(report.resources.map(({ swap }) => swap).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 500 }, (_, i) => i + 1)
      )
      expect((await settledStatus(driver)).bindings).toEqual([])
      expect(restored.runtime.active).toBe(0)
      expect(restored.runtime.scripts).toBeLessThanOrEqual(baseline.runtime.scripts)
      expect(restored.runtime.retained).toBeLessThanOrEqual(baseline.runtime.retained)
      expect(at500.runtime.families).toBe(at100.runtime.families)
      expect(at500.runtime.styles).toBe(at100.runtime.styles)
      expect(at500.runtime.retained).toBeLessThanOrEqual(at100.runtime.retained)
      expect(at100.runtime.storeSubscriptions).toEqual(expect.any(Number))
      expect(at500.runtime.storeSubscriptions).toBe(at100.runtime.storeSubscriptions)
      expect(at500.workers).toEqual(at100.workers)
      expect(p95, 'warm save-to-painted DOM p95 (ms)').toBeLessThan(1_000)
      expect(slowestBurst, 'slowest paired burst to painted DOM (ms)').toBeLessThan(2_000)

      const restore = restoreApproval
      restoreApproval = undefined
      const approvals = await restore()
      log('native approval requests', approvals)
      for (const root of ROOTS) {
        const checkout = join(proof.directory, root)
        const approved = approvals.some(({ message, detail }) => {
          const text = `${message}\n${detail ?? ''}`
          return text.includes(checkout) && text.includes(MODULES[root])
        })
        expect(approved, `native approval identifies ${checkout} and ${MODULES[root]}`).toBe(true)
      }
    } catch (error) {
      log('proof-failure', error instanceof Error ? (error.stack ?? error.message) : String(error))
      await screenshot('failure').catch((screenshotError) =>
        log('failure-screenshot-error', String(screenshotError))
      )
      throw error
    } finally {
      if (restoreApproval) {
        log('native approval requests', await restoreApproval())
      }
    }
  })
}
