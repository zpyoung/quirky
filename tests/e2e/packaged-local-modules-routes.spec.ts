import { constants } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import type { ElectronApplication } from '@stablyai/playwright-test'
import { allowedRoutes } from '../../src/shared/local-modules/activation-plan'
import {
  appliedIndex,
  boardFilter,
  clickSwitchOnce,
  editSource,
  markers,
  MODULES,
  switchRow,
  writeSource
} from './helpers/local-modules-nested-proof'
import {
  attachModule,
  bindingFor,
  closeBoard,
  closeLiveTerminals,
  createRoutesCheckouts,
  createRoutesCli,
  createRoutesFixture,
  hookedChildSource,
  MISSING_EXPORT,
  missingExportParentSource,
  openBoard,
  openPopout,
  readShortcutsHeading,
  SHARED_EXPORT_B,
  SHARED_HELPER,
  sharedHelperSource,
  sharedImporterSource,
  STORE_ENTRY,
  STORE_HELPER,
  storeHelperSource,
  stubRouteApprovals,
  stagedPlan,
  throwingStoreHelperSource,
  watchNavigations,
  writeSharedHelper,
  writeStoreHelper,
  type RoutesCheckouts,
  type RoutesCli,
  type RoutesFixture
} from './helpers/local-modules-routes'
import { createLocalModulesProductDriver } from './helpers/local-modules-product-driver'
import {
  activateWorkspace,
  addLocalModulesProjects,
  dismissObstructingNotifications,
  editSharedStyle,
  expectHidden,
  expectNotesEditor,
  expectPackagedEntry,
  noteRow,
  NOTE_TEXT,
  NOTES,
  openExplorer,
  rootStyle,
  screenshot,
  SHARED_STYLE,
  STYLE_PROPERTY,
  TIMEOUT
} from './helpers/local-modules-project'
import { expect, test as appTest } from './helpers/quirky-app'

const executable = process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE
const reportDirectory = process.env.QUIRKY_LAB_REPORT_DIR

if (reportDirectory !== undefined && !executable) {
  throw new Error('Local modules qualification requires QUIRKY_E2E_PACKAGED_EXECUTABLE')
}

const test = appTest.extend<{ rig: RoutesFixture }, { checkouts: RoutesCheckouts }>({
  checkouts: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright requires destructured fixture dependencies.
    async ({}, provide) => {
      const checkouts = await createRoutesCheckouts()
      try {
        await provide(checkouts)
      } finally {
        await checkouts.dispose()
      }
    },
    // Three whole-repository worktrees are written and removed outside any test's own budget.
    { scope: 'worker', timeout: 5 * 60_000 }
  ],
  rig: async ({ checkouts }, provide) => {
    if (!reportDirectory || !executable) {
      throw new Error('QUIRKY_LAB_REPORT_DIR and QUIRKY_E2E_PACKAGED_EXECUTABLE are required')
    }
    expect(process.platform, 'the proof must use the macOS package').toBe('darwin')
    await access(executable, constants.X_OK)
    const rig = await createRoutesFixture(reportDirectory, checkouts)
    try {
      await provide(rig)
    } finally {
      await rig.dispose()
    }
  },
  quirkyAppExtraArgs: async ({ rig }, provide) => {
    // Build the worktrees before Electron can fall back to a development launch.
    void rig
    await provide(['--local-modules'])
  }
})

test.use({ seedTestRepo: false })

async function launch(app: ElectronApplication, rig: RoutesFixture) {
  const page = await app.firstWindow({ timeout: TIMEOUT })
  await page.waitForLoadState('domcontentloaded', { timeout: TIMEOUT })
  const localUrl = await expectPackagedEntry(app, page, 'local-index.html')
  await dismissObstructingNotifications(page)
  await expect(page.locator('[data-sidebar-header-actions]')).toBeVisible({ timeout: TIMEOUT })
  const workspaces = await addLocalModulesProjects(page, rig.projects)
  const navigations = watchNavigations(page)
  page.on('console', (message) => {
    if (message.type() === 'error') {
      console.error(message.text().slice(0, 500))
    }
  })
  page.on('pageerror', (error) => console.error(error.message))
  const cli = await createRoutesCli(app)
  const driver = await createLocalModulesProductDriver(app, page)
  const approvals = await stubRouteApprovals(app)
  expect(await cli.status()).toMatchObject({ enabled: true, available: true, bindings: [] })
  return { page, localUrl, workspaces, navigations, cli, driver, approvals }
}

async function settledOnCurrentRevision(cli: RoutesCli): Promise<void> {
  await expect
    .poll(
      async () => {
        const status = await cli.status()
        return (
          appliedIndex(status) !== undefined &&
          status.bindings.every(({ plan }) => plan === undefined)
        )
      },
      { timeout: 60_000, message: 'the index window runs the current revision with no staged plan' }
    )
    .toBe(true)
}

if (reportDirectory !== undefined) {
  test.describe.configure({ timeout: 8 * 60_000 })

  test('applies compatible edits from three worktrees and a folder live, then remounts only the child', async ({
    rig,
    electronApp
  }, info) => {
    const { page, cli, navigations, approvals } = await launch(electronApp, rig)
    try {
      const query = await test.step('Open the live workspace filter', async () => {
        const opened = await openBoard(page)
        await markers(page, opened)
        return opened
      })
      const startDocument = await page.evaluateHandle(() => window.document)
      const win = await electronApp.browserWindow(page)
      const rendererPid = await win.evaluate((window) => window.webContents.getOSProcessId())
      const initialNavigations = navigations.length
      const expectSameDocument = async (): Promise<void> => {
        expect(navigations.slice(initialNavigations), 'no main-frame navigation').toEqual([])
        expect(await startDocument.evaluate((original) => original === window.document)).toBe(true)
        expect(await win.evaluate((window) => window.webContents.getOSProcessId())).toBe(
          rendererPid
        )
      }
      const { menu } = boardFilter(page)

      const ids = await test.step('Attach A, B, C worktrees and the non-Git folder D', async () => {
        await writeSource(rig, 'A', editSource(rig, 'A', 'A1'))
        const a = await attachModule(cli, rig.checkouts.A, MODULES.A)
        await markers(page, query, 'A1')
        await writeSource(rig, 'B', editSource(rig, 'B', 'B1'))
        const b = await attachModule(cli, rig.checkouts.B, MODULES.B)
        await markers(page, query, 'A1', 'B1')
        await writeSource(rig, 'C', editSource(rig, 'C', 'C1'))
        const c = await attachModule(cli, rig.checkouts.C, MODULES.C)
        await editSharedStyle(rig.styleFolder, 'D1')
        const d = await attachModule(cli, rig.styleFolder.root, SHARED_STYLE)
        await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, 'D1', { timeout: TIMEOUT })
        await markers(page, query, 'A1', 'B1')
        return { a, b, c, d }
      })

      await test.step('Save all four at once and keep the same document and query', async () => {
        await Promise.all([
          writeSource(rig, 'A', editSource(rig, 'A', 'A2')),
          writeSource(rig, 'B', editSource(rig, 'B', 'B2')),
          writeSource(rig, 'C', editSource(rig, 'C', 'C2')),
          editSharedStyle(rig.styleFolder, 'D2')
        ])
        await markers(page, query, 'A2', 'B2')
        await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, 'D2', { timeout: TIMEOUT })
        await settledOnCurrentRevision(cli)
        const status = await cli.status()
        expect(status.bindings.map(({ id }) => id).sort()).toEqual(Object.values(ids).sort())
        expect(status.bindings.every(({ state }) => state === 'active')).toBe(true)
        await expectSameDocument()
        await screenshot(page, info, 'routes-01-composed')
      })

      const plan =
        await test.step('Stage a hook added to the child as a remount plan', async () => {
          await writeSource(rig, 'B', hookedChildSource(rig, 'B3-HOOK'))
          const staged = await stagedPlan(cli, ids.b, 'remount')
          const group = staged.groups.find(({ action }) => action === 'remount')
          expect(group?.moduleIds).toContain(MODULES.B)
          expect(group?.owners).toContain(ids.b)
          expect(staged.consent).toContain('reset-state')
          expect(allowedRoutes(staged)).toContain('remount')
          expect(
            (await cli.ok(['plan', ids.b])).plan,
            'the CLI plan matches the status plan'
          ).toEqual(staged)
          // the live version keeps running until the plan is applied
          await markers(page, query, 'A2', 'B2')
          await screenshot(page, info, 'routes-02-remount-staged')
          return staged
        })

      await test.step('Keep the open board and its query while a dialog blocks the remount', async () => {
        const child = await switchRow(menu, 'B2').elementHandle({ timeout: TIMEOUT })
        try {
          const refusal = await cli.refused(['apply', plan.id, '--route', 'remount'])
          expect(refusal.blockers.join('\n')).toMatch(/open dialog/i)
          expect(await approvals.prompts(), 'blocked plans are not offered for consent').toEqual([])
          expect(await child.evaluate((node) => node.isConnected)).toBe(true)
          await markers(page, query, 'A2', 'B2')
          await expectSameDocument()
        } finally {
          await child.dispose()
        }
        await closeBoard(page, query)
      })

      await test.step('Decline once, then remount the child inside the open options menu', async () => {
        const trigger = page.locator('[data-view-menu-trigger="filter"]')
        await trigger.click({ timeout: TIMEOUT })
        const options = page.getByRole('menu')
        const row = switchRow(options, 'B2')
        await expect(row).toBeVisible({ timeout: TIMEOUT })
        const child = await row.elementHandle({ timeout: TIMEOUT })
        const container = await options.elementHandle({ timeout: TIMEOUT })
        try {
          await approvals.policy('decline')
          const declined = await cli.refused(['apply', plan.id, '--route', 'remount'])
          expect(declined.message).toMatch(/not approved/i)
          const [prompt] = await approvals.prompts()
          expect(prompt?.buttons).toEqual(['Keep Current', 'Apply with Reset'])
          expect(prompt?.detail).toContain(`Plan: ${plan.id.slice(0, 12)}`)
          expect(await child.evaluate((node) => node.isConnected)).toBe(true)
          await expect(row).toBeVisible({ timeout: TIMEOUT })
          expect((await cli.status()).bindings.find(({ id }) => id === ids.b)?.plan?.id).toBe(
            plan.id
          )
          await expectSameDocument()

          await approvals.policy('approve')
          await cli.ok(['apply', plan.id, '--route', 'remount'])
          const hooked = switchRow(options, 'B3-HOOK')
          await expect(hooked).toBeVisible({ timeout: TIMEOUT })
          await expect
            .poll(() => child.evaluate((node) => node.isConnected), {
              timeout: TIMEOUT,
              message: 'the child instance was remounted'
            })
            .toBe(false)
          expect(
            await container.evaluate((node) => node.isConnected),
            'the menu that hosts the child stays mounted'
          ).toBe(true)
          await expect(trigger).toHaveAttribute('aria-expanded', 'true')
          expect(await approvals.prompts()).toHaveLength(2)
          await expectSameDocument()
          await clickSwitchOnce(hooked)
          await clickSwitchOnce(hooked)
          await screenshot(page, info, 'routes-03-child-remounted')
        } finally {
          await child.dispose()
          await container.dispose()
        }
        expect((await cli.status()).bindings.find(({ id }) => id === ids.b)?.plan).toBeUndefined()
        await trigger.click({ timeout: TIMEOUT })
        await expect(options).toBeHidden({ timeout: TIMEOUT })
      })

      await test.step('Show the remounted child, the parent and the settings edit', async () => {
        const reopened = await openBoard(page)
        await markers(page, reopened, 'A2', 'B3-HOOK')
        await closeBoard(page, reopened)
        expect(await readShortcutsHeading(page)).toBe('Keyboard Shortcuts C2')
        await expectSameDocument()
        await expectHidden(electronApp)
      })
    } finally {
      await approvals.restore()
    }
  })

  test('reloads only the index window for a store helper, refusing stale plans and drafts', async ({
    rig,
    electronApp
  }, info) => {
    const { page, localUrl, workspaces, navigations, cli, driver, approvals } = await launch(
      electronApp,
      rig
    )
    try {
      const [alpha] = workspaces
      if (!alpha) {
        throw new Error('Expected a seeded workspace')
      }
      const note = await test.step('Open a real note with its shell closed', async () => {
        await activateWorkspace(page, alpha)
        await openExplorer(page)
        await noteRow(page).dblclick({ timeout: TIMEOUT })
        const editor = await expectNotesEditor(page, NOTE_TEXT)
        await closeLiveTerminals(page)
        return editor
      })
      const popout = await openPopout(electronApp, page)
      const popoutDocument = await popout.evaluate(() => performance.timeOrigin)

      const ids =
        await test.step('Attach A, B, C, D live and the store helper as a staged plan', async () => {
          const query = await openBoard(page)
          await writeSource(rig, 'A', editSource(rig, 'A', 'A1'))
          const a = await attachModule(cli, rig.checkouts.A, MODULES.A)
          await writeSource(rig, 'B', editSource(rig, 'B', 'B1'))
          const b = await attachModule(cli, rig.checkouts.B, MODULES.B)
          await writeSource(rig, 'C', editSource(rig, 'C', 'C1'))
          const c = await attachModule(cli, rig.checkouts.C, MODULES.C)
          await editSharedStyle(rig.styleFolder, 'D1')
          const d = await attachModule(cli, rig.styleFolder.root, SHARED_STYLE)
          await markers(page, query, 'A1', 'B1')
          await writeStoreHelper(rig, storeHelperSource(rig, 'S1'))
          const store = await attachModule(cli, rig.checkouts.C, STORE_HELPER)
          await markers(page, query, 'A1', 'B1')
          await closeBoard(page, query)
          return { a, b, c, d, store }
        })

      const firstPlan =
        await test.step('Plan lists the index window and the store chain', async () => {
          const plan = await stagedPlan(cli, ids.store, 'reload-windows')
          const group = plan.groups.find(({ action }) => action === 'reload-windows')
          expect(group?.windows).toContain('index')
          expect(group?.moduleIds).toContain(STORE_HELPER)
          const chains = [group?.chain ?? [], ...(group?.chains ?? [])]
          expect(
            chains.some((chain) => chain.includes(STORE_HELPER) && chain.includes(STORE_ENTRY))
          ).toBe(true)
          expect(plan.consent).toEqual(expect.arrayContaining(['reload-windows', 'reset-state']))
          expect(allowedRoutes(plan)).toContain('reload-windows')
          expect((await cli.ok(['plan', ids.store])).plan).toEqual(plan)
          return plan
        })

      const secondPlan =
        await test.step('Refuse a plan whose source changed during consent', async () => {
          const reloads = navigations.length
          await approvals.policy('hold')
          const pending = cli.refused(['apply', firstPlan.id])
          await expect.poll(() => approvals.pending(), { timeout: TIMEOUT }).toBe(1)
          await writeStoreHelper(rig, storeHelperSource(rig, 'S2'))
          await expect
            .poll(
              async () =>
                (await cli.status()).bindings.find(({ id }) => id === ids.store)?.plan?.id,
              { timeout: TIMEOUT, message: 'the edit replaces the staged plan' }
            )
            .not.toBe(firstPlan.id)
          await approvals.release(true)
          const refusal = await pending
          expect(refusal.message).toMatch(/stale|changed during approval|replaced/i)
          await approvals.policy('approve')
          expect(navigations.length, 'a stale plan never reloads').toBe(reloads)
          return stagedPlan(cli, ids.store, 'reload-windows')
        })

      const savedText = `${NOTE_TEXT} kept across the reload`
      await test.step('Refuse while a note draft is unsaved', async () => {
        await expect(note).toBeEditable({ timeout: TIMEOUT })
        await note.getByText(NOTE_TEXT, { exact: true }).click({ timeout: TIMEOUT })
        await note.press('Meta+ArrowRight', { timeout: TIMEOUT })
        await page.keyboard.insertText(' kept across the reload')
        await expect(note).toContainText(savedText, { timeout: TIMEOUT })
        const dirtyTab = page
          .locator('[data-tab-id]')
          .filter({ has: page.getByText(NOTES, { exact: true }) })
          .locator('[data-tab-dirty="true"]')
        await expect(dirtyTab).toHaveCount(1, { timeout: TIMEOUT })
        const prompts = (await approvals.prompts()).length
        const reloads = navigations.length
        const refusal = await cli.refused(['apply', secondPlan.id])
        expect(refusal.blockers.join('\n')).toMatch(/unsaved editor changes/i)
        expect(await approvals.prompts(), 'blocked plans are not offered for consent').toHaveLength(
          prompts
        )
        expect(navigations.length).toBe(reloads)
        await expectNotesEditor(page, savedText)
        await screenshot(page, info, 'routes-04-draft-blocks-reload')

        await note.press('ControlOrMeta+s', { timeout: TIMEOUT })
        await expect(dirtyTab).toHaveCount(0, { timeout: TIMEOUT })
        expect(await readFile(rig.notesPath, 'utf8')).toContain(savedText)
      })

      await test.step('Apply on a clean window and reboot into the combined candidate', async () => {
        const reloads = navigations.length
        await cli.ok(['apply', secondPlan.id])
        await settledOnCurrentRevision(cli)
        expect(navigations.length, 'the index window reloaded').toBeGreaterThan(reloads)
        await page.waitForLoadState('domcontentloaded', { timeout: TIMEOUT })
        await expect(page).toHaveURL(localUrl, { timeout: TIMEOUT })
        await expect(page.locator('[data-sidebar-header-actions]')).toBeVisible({
          timeout: TIMEOUT
        })
        const prompts = await approvals.prompts()
        expect(prompts.at(-1)?.detail).toContain('Windows: index')
        await expect
          .poll(
            async () => (await driver.snapshot()).modules.some(({ id }) => id === STORE_HELPER),
            {
              timeout: TIMEOUT
            }
          )
          .toBe(true)

        await expectNotesEditor(page, savedText)
        const query = await openBoard(page)
        await markers(page, query, 'A1', 'B1')
        await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, 'D1', { timeout: TIMEOUT })
        await screenshot(page, info, 'routes-05-candidate-booted')
        await closeBoard(page, query)
        expect(await readShortcutsHeading(page)).toBe('Keyboard Shortcuts C1')
        expect(navigations.length, 'restoring the workspace must not trigger recovery').toBe(
          reloads + 1
        )

        const reloaded = new Set(secondPlan.groups.flatMap(({ windows }) => windows))
        expect(reloaded.has('index')).toBe(true)
        if (!reloaded.has('popout')) {
          expect(
            await popout.evaluate(() => performance.timeOrigin),
            'a window outside the plan keeps its document'
          ).toBe(popoutDocument)
        }
        await expectHidden(electronApp)
      })

      await test.step('Detach C then A, then A then C, while B keeps working', async () => {
        const attached = { A: ids.a, C: ids.c }
        for (const [pass, order] of (
          [
            ['C', 'A'],
            ['A', 'C']
          ] as const
        ).entries()) {
          if (pass > 0) {
            attached.A = await attachModule(cli, rig.checkouts.A, MODULES.A)
            attached.C = await attachModule(cli, rig.checkouts.C, MODULES.C)
          }
          const query = await openBoard(page)
          let parent: string | undefined = 'A1'
          await markers(page, query, parent, 'B1')
          for (const root of order) {
            await cli.ok(['detach', attached[root]])
            if (root === 'A') {
              parent = undefined
            }
            await markers(page, query, parent, 'B1')
          }
          await closeBoard(page, query)
          expect(await readShortcutsHeading(page)).toBe('Keyboard Shortcuts')
          await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, 'D1')
        }
        const status = await cli.status()
        expect(bindingFor(status, rig.checkouts.B, MODULES.B)?.state).toBe('active')
        expect(bindingFor(status, rig.checkouts.C, STORE_HELPER)?.state).toBe('active')
      })
    } finally {
      await approvals.restore()
    }
  })

  test('rolls back a window boot that throws and recovers to a working document', async ({
    rig,
    electronApp
  }, info) => {
    const { page, localUrl, navigations, cli, driver, approvals } = await launch(electronApp, rig)
    try {
      const store =
        await test.step('Boot a first good store helper through the reload route', async () => {
          await writeSource(rig, 'A', editSource(rig, 'A', 'A1'))
          await attachModule(cli, rig.checkouts.A, MODULES.A)
          await writeStoreHelper(rig, storeHelperSource(rig, 'S1'))
          const id = await attachModule(cli, rig.checkouts.C, STORE_HELPER)
          const plan = await stagedPlan(cli, id, 'reload-windows')
          await cli.ok(['apply', plan.id])
          await settledOnCurrentRevision(cli)
          await expect(page.locator('[data-sidebar-header-actions]')).toBeVisible({
            timeout: TIMEOUT
          })
          return { id, plan }
        })
      const good = (await driver.snapshot()).modules.find(({ id }) => id === STORE_HELPER)?.digest
      expect(good).toBeDefined()

      await test.step('Apply an overlay that throws while the window boots', async () => {
        await writeStoreHelper(rig, throwingStoreHelperSource(rig))
        const plan = await stagedPlan(cli, store.id, 'reload-windows')
        expect(plan.id).not.toBe(store.plan.id)
        const before = navigations.length
        const refusal = await cli.refused(['apply', plan.id])
        expect(refusal.message).toMatch(/previous version was restored/i)

        await expect(page.locator('[data-sidebar-header-actions]')).toBeVisible({
          timeout: 60_000
        })
        await expect(
          page.getByRole('button', { name: 'Workspace board', exact: true })
        ).toBeVisible({ timeout: TIMEOUT })
        const settled = navigations.length
        expect(settled - before, 'one failed boot and one recovery at most').toBeLessThanOrEqual(3)
        await page.waitForTimeout(3_000)
        expect(navigations.length, 'no reload loop').toBe(settled)
        await screenshot(page, info, 'routes-06-boot-failure-recovered')

        const status = await cli.status()
        if (status.enabled) {
          expect(page.url()).toBe(localUrl)
          expect(
            (await driver.snapshot()).modules.find(({ id }) => id === STORE_HELPER)?.digest,
            'the binding is back on its previous version'
          ).toBe(good)
          expect(status.windows.every(({ error }) => error === undefined)).toBe(true)
        } else {
          expect(page.url()).toBe(new URL('index.html', localUrl).href)
          expect(status.bindings).toEqual([])
        }
        await expectHidden(electronApp)
      })
    } finally {
      await approvals.restore()
    }
  })

  test('refuses two bindings on one module and a missing export, naming the chain', async ({
    rig,
    electronApp
  }, info) => {
    const { page, cli, driver, approvals } = await launch(electronApp, rig)
    try {
      const query = await openBoard(page)
      await writeSource(rig, 'A', editSource(rig, 'A', 'A1'))
      const a = await attachModule(cli, rig.checkouts.A, MODULES.A)
      await writeSource(rig, 'B', editSource(rig, 'B', 'B1'))
      const b = await attachModule(cli, rig.checkouts.B, MODULES.B)
      await markers(page, query, 'A1', 'B1')

      await test.step('A second checkout claiming the same module is refused', async () => {
        const preview = await driver.command({
          action: 'preview',
          root: rig.checkouts.B,
          selection: MODULES.A
        })
        expect(preview.preview?.conflicts).toContainEqual({ bindingId: a, moduleId: MODULES.A })
        const refusal = await cli.refused(
          ['attach', '--root', rig.checkouts.B, MODULES.A],
          rig.checkouts.B
        )
        expect(refusal.message).toContain(MODULES.A)
        expect(refusal.message).toContain(a)
        expect(refusal.message).toContain(rig.checkouts.B)
        expect((await cli.status()).bindings.map(({ id }) => id).sort()).toEqual([a, b].sort())
        await markers(page, query, 'A1', 'B1')
      })

      await test.step('A parent importing a name the child lacks is blocked with the chain', async () => {
        await writeSource(rig, 'A', missingExportParentSource(rig))
        await expect
          .poll(
            async () => {
              const binding = (await cli.status()).bindings.find(({ id }) => id === a)
              return JSON.stringify(binding?.diagnostics ?? [])
            },
            { timeout: TIMEOUT, message: 'the parent edit is rejected' }
          )
          .toContain(MISSING_EXPORT)
        const diagnostics = (await cli.status()).bindings.find(({ id }) => id === a)?.diagnostics
        const blocked = diagnostics?.find(({ message }) => message.includes(MISSING_EXPORT))
        expect(blocked?.message).toContain(MODULES.B)
        expect(blocked?.importChain).toEqual([MODULES.A, MODULES.B])
        expect((await cli.status()).bindings.find(({ id }) => id === a)?.plan).toBeUndefined()
        await markers(page, query, 'A1', 'B1')
        await screenshot(page, info, 'routes-07-missing-export-blocked')

        await writeSource(rig, 'A', editSource(rig, 'A', 'A2'))
        await markers(page, query, 'A2', 'B1')
        await expectHidden(electronApp)
      })
    } finally {
      await approvals.restore()
    }
  })

  test('refuses a shared helper edit that removes an export another worktree imports, until that importer detaches', async ({
    rig,
    electronApp
  }, info) => {
    const { page, cli, driver, approvals } = await launch(electronApp, rig)
    try {
      const query = await openBoard(page)
      const shared =
        await test.step('Compose a shared helper with importers from two other worktrees', async () => {
          await writeSharedHelper(rig, sharedHelperSource(rig, true))
          const helper = await attachModule(cli, rig.checkouts.C, SHARED_HELPER)
          await writeSource(rig, 'A', sharedImporterSource(rig, 'A'))
          const a = await attachModule(cli, rig.checkouts.A, MODULES.A)
          await writeSource(rig, 'B', sharedImporterSource(rig, 'B'))
          const b = await attachModule(cli, rig.checkouts.B, MODULES.B)
          await markers(page, query, 'SA1', 'SB1')
          return { helper, a, b }
        })
      const publishedDigest = async (): Promise<string | undefined> =>
        (await driver.snapshot()).modules.find(({ id }) => id === SHARED_HELPER)?.digest
      const composed = await publishedDigest()
      expect(composed).toBeDefined()
      const activeRevision = (await cli.status()).bindings.find(
        ({ id }) => id === shared.helper
      )?.activeRevision
      expect(activeRevision).toBeDefined()

      await test.step('Refuse the removal, naming the importer chain, and keep all three running', async () => {
        await writeSharedHelper(rig, sharedHelperSource(rig, false))
        await expect
          .poll(
            async () =>
              JSON.stringify(
                (await cli.status()).bindings.find(({ id }) => id === shared.helper)?.diagnostics ??
                  []
              ),
            { timeout: TIMEOUT, message: 'the helper edit is rejected' }
          )
          .toContain(SHARED_EXPORT_B)
        const status = await cli.status()
        const refused = status.bindings
          .find(({ id }) => id === shared.helper)
          ?.diagnostics?.find(({ message }) => message.includes(SHARED_EXPORT_B))
        expect(
          refused?.importChain,
          'the chain runs from the importing worktree to the helper'
        ).toEqual([MODULES.B, SHARED_HELPER])
        expect(refused?.moduleId).toBe(MODULES.B)
        expect(refused?.message).toContain(MODULES.B)
        expect(refused?.message).toContain(SHARED_HELPER)
        expect(
          bindingFor(status, rig.checkouts.B, MODULES.B)?.id,
          'the importer is binding B'
        ).toBe(shared.b)
        expect(status.bindings.find(({ id }) => id === shared.helper)).toMatchObject({
          state: 'error',
          activeRevision,
          revisions: { active: activeRevision, lastGood: activeRevision }
        })
        for (const id of [shared.a, shared.b]) {
          const importer = status.bindings.find((binding) => binding.id === id)
          expect(importer?.state).toBe('active')
          expect(importer?.diagnostics).toBeUndefined()
        }
        expect(await publishedDigest(), 'the running helper is the one both importers use').toBe(
          composed
        )
        await markers(page, query, 'SA1', 'SB1')
        await screenshot(page, info, 'routes-08-shared-export-refused')
      })

      await test.step('Detach the importer and apply the removal', async () => {
        await cli.ok(['detach', shared.b])
        await markers(page, query, 'SA1')
        // a save is what retries a refused build; detaching only frees the export
        await writeSharedHelper(rig, `${sharedHelperSource(rig, false)}\n`)
        await expect
          .poll(publishedDigest, { timeout: TIMEOUT, message: 'the removal is published' })
          .not.toBe(composed)
        const status = await cli.status()
        const helper = status.bindings.find(({ id }) => id === shared.helper)
        expect(helper?.state).toBe('active')
        expect(helper?.diagnostics).toBeUndefined()
        expect(helper?.plan).toBeUndefined()
        expect(status.bindings.find(({ id }) => id === shared.a)?.state).toBe('active')
        await markers(page, query, 'SA1')
        await expectHidden(electronApp)
      })
    } finally {
      await approvals.restore()
    }
  })
}
