/// <reference lib="es2024.promise" />
import type { ElectronApplication, Page, TestInfo } from '@stablyai/playwright-test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readBundledWebClientFiles } from '../../../src/shared/bundled-web-client-manifest'
import { LOCAL_MODULE_SCHEME } from '../../../src/shared/local-modules/artifacts'
import { LOCAL_MODULES_CHANNELS } from '../../../src/shared/local-modules/control'
import type { RuntimeWorktreePsSummary } from '../../../src/shared/runtime-worktree-contracts'
import {
  DIRECTORY,
  LINKED_PROPERTY,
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
  noteRow,
  openExplorer,
  rootStyle,
  screenshot,
  toolbarTitle,
  writeFolderExplorerModules
} from './local-modules-project'
import {
  createLocalModulesProductDriver,
  stubLocalModuleApproval
} from './local-modules-product-driver'
import {
  createDesktopMobilePairingOffer,
  createRuntimeDesktopPairingOffer,
  launchPairedWebClient
} from './paired-electron-client'
import { pairMobileClient } from './paired-mobile-client'
import { expect, test } from './quirky-app'

export async function expectPairedWebIsStock(
  page: Page,
  installedFiles: { has: (file: string) => boolean }
) {
  const title = toolbarTitle(page)
  await expect(title).toHaveText(PROJECT)
  await expect(title).toHaveCSS('z-index', 'auto')
  await expect(title).toHaveCSS(LINKED_PROPERTY, '')
  await expect(title).toHaveCSS('background-image', 'none')
  await expect(rootStyle(page)).toHaveCSS(STYLE_PROPERTY, '')
  const { bundles, ...isolation } = await page.evaluate((scheme) => {
    const artifacts: string[] = []
    const bundles: string[] = []
    for (const { name } of performance.getEntriesByType('resource')) {
      if (name.startsWith(`${scheme}:`) || name.includes('/local-assets/')) {
        artifacts.push(name)
      }
      const url = new URL(name)
      if (
        url.origin === location.origin &&
        /^\/(?:assets|cmaps|standard_fonts|wasm)\//.test(url.pathname)
      ) {
        const bundle = url.pathname.slice(1)
        if (!bundles.includes(bundle)) {
          bundles.push(bundle)
        }
      }
    }
    return {
      runtime: Reflect.has(globalThis, '__quirkyLocalModules'),
      bridge: Boolean(window.api.localModules),
      artifacts,
      bundles
    }
  }, LOCAL_MODULE_SCHEME)
  expect(isolation).toEqual({ runtime: false, bridge: false, artifacts: [] })
  expect(
    bundles.some((file) => file.endsWith('.js')),
    'the paired browser must load the web bundle'
  ).toBe(true)
  expect(bundles.filter((file) => !installedFiles.has(file))).toEqual([])
}

const REFUSED_BROWSER_TOAST = 'Quirky refused this browser'

function sanitizedPathKind(rawUrl: string) {
  let pathname: string
  try {
    pathname = new URL(rawUrl).pathname
  } catch {
    return 'unavailable'
  }
  return pathname === '/web-index.html' || pathname === '/' ? pathname : 'other'
}

async function hasRefusedBrowserToast(page: Page) {
  return page
    .evaluate((title) => {
      return Array.from(document.querySelectorAll('[data-sonner-toast]')).some((node) => {
        const text = node.textContent?.replace(/\s+/g, ' ').trim() ?? ''
        return text.startsWith(title)
      })
    }, REFUSED_BROWSER_TOAST)
    .catch(() => false)
}

async function waitForPairedWeb(page: Page, isReady: () => Promise<boolean>) {
  let refused = false
  await expect
    .poll(
      async () => {
        if (await hasRefusedBrowserToast(page)) {
          refused = true
          return true
        }
        return isReady()
      },
      {
        timeout: TIMEOUT,
        message: 'the paired browser must become ready or show the refusal toast'
      }
    )
    .toBe(true)
  if (refused) {
    throw new Error(
      `Paired web browser was refused before workspace hydration (refusedToast=true, hydrated=false, path=${sanitizedPathKind(page.url())})`
    )
  }
}

export async function openPairedFolder(page: Page, workspace: string, folder: string) {
  // Startup owns pairing exchange and key migration; an early RPC can succeed while hydration is refused, so only the hydrated row counts as ready.
  const toggle = page.getByRole('button', { name: 'Toggle sidebar', exact: true })
  const row = page
    .getByRole('listbox', { name: 'Worktrees', exact: true })
    .getByRole('option')
    .and(page.locator(`[data-worktree-id=${JSON.stringify(workspace)}]`))
  await waitForPairedWeb(page, () => toggle.first().isVisible())
  if (!(await page.locator('[data-sidebar-resize-handle]').isVisible())) {
    await toggle.click({ timeout: TIMEOUT })
  }
  await waitForPairedWeb(page, () => row.first().isVisible())
  await expect(row, 'the paired browser must hydrate the folder workspace').toBeVisible({
    timeout: TIMEOUT
  })
  await activateWorkspace(page, workspace)
  const repo = await page.evaluate(
    async (path) => (await window.api.repos.list()).find((entry) => entry.path === path),
    folder
  )
  expect(repo, 'the authenticated browser catalog must include the ordinary folder').toMatchObject({
    kind: 'folder',
    displayName: PROJECT
  })
  await openExplorer(page, 'web')
  await expect(noteRow(page)).toBeVisible({ timeout: TIMEOUT })
}

const WEB_AUTH_DENIAL_PHASES = {
  connecting: true,
  handshaking: true,
  migrating: true,
  connected: true,
  'auth-failed': true,
  startup: true,
  request: true,
  subscription: true
}
const WEB_AUTH_DENIAL_CODES = { unauthorized: true, forbidden: true }
const WEB_AUTH_DENIAL_REASONS = {
  caller_not_allowed: true,
  unauthorized: true,
  forbidden: true,
  'device-revoked': true,
  'device-downgraded': true,
  'insecure-origin': true
}
const WEB_AUTH_DENIAL_METHOD = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/

function webAuthDenialField(text: string, keys: readonly string[]) {
  for (const key of keys) {
    const match = new RegExp(`\\b${key}\\b\\s*[:=]\\s*"?([A-Za-z0-9_.-]+)"?`).exec(text)
    if (match) {
      return match[1]
    }
  }
  return undefined
}

// Why allowlists only: console text can carry pairing material, so the attachment keeps predefined field values and never raw lines.
function sanitizedWebAuthDenials(messages: readonly { text(): string }[]) {
  const denials: { phase: string; method: string; code: string; reason: string }[] = []
  for (const message of messages) {
    if (denials.length >= 20) {
      break
    }
    let text: string
    try {
      text = message.text()
    } catch {
      continue
    }
    if (
      !/^\s*\[web\]/i.test(text) ||
      !/(auth|unauthorized|forbidden|denied|caller_not_allowed)/i.test(text)
    ) {
      continue
    }
    const phase = webAuthDenialField(text, ['phase', 'state', 'stage'])
    const method = webAuthDenialField(text, ['method', 'rpcMethod', 'rpc'])
    const code = webAuthDenialField(text, ['code', 'errorCode', 'error'])
    const reason = webAuthDenialField(text, ['reason'])
    const denial = {
      phase: phase && phase in WEB_AUTH_DENIAL_PHASES ? phase : 'other',
      method: method && WEB_AUTH_DENIAL_METHOD.test(method) ? method : 'other',
      code: code && code in WEB_AUTH_DENIAL_CODES ? code : 'other',
      reason: reason && reason in WEB_AUTH_DENIAL_REASONS ? reason : 'other'
    }
    if (
      denials.some(
        (entry) =>
          entry.phase === denial.phase &&
          entry.method === denial.method &&
          entry.code === denial.code &&
          entry.reason === denial.reason
      )
    ) {
      continue
    }
    denials.push(denial)
  }
  return denials
}

export async function attachPairedWebFailure(page: Page, info: TestInfo) {
  // Preserve the original failure if the renderer crashed before it could report these.
  await Promise.allSettled([
    (async () => {
      const ui = await page.evaluate(
        (title) => ({
          readyState: document.readyState,
          bridgePresent: Boolean(window.api?.repos),
          refusedToast: Array.from(document.querySelectorAll('[data-sonner-toast]')).some(
            (node) => {
              const text = node.textContent?.replace(/\s+/g, ' ').trim() ?? ''
              return text.startsWith(title)
            }
          ),
          sidebarPresent: Boolean(document.querySelector('[data-worktree-sidebar]')),
          hydratedRows: document.querySelectorAll(
            '[data-worktree-sidebar] [role="option"][data-worktree-id]'
          ).length,
          scriptPaths: Array.from(
            document.querySelectorAll('script[src]'),
            (node) => new URL(node.getAttribute('src') ?? '', document.baseURI).pathname
          ).filter((pathname) => /^\/(?:assets|cmaps|standard_fonts|wasm)\//.test(pathname)),
          worktreeLists: document.querySelectorAll('[role="listbox"][aria-label="Worktrees"]')
            .length
        }),
        REFUSED_BROWSER_TOAST
      )
      const probe = await page.evaluate(async () => {
        const pick = (value: unknown, allowed: readonly string[]) =>
          typeof value === 'string' && allowed.includes(value) ? value : null
        try {
          const timeout = Promise.withResolvers()
          setTimeout(() => timeout.reject(new Error('probe timeout')), 5_000)
          const repos = await Promise.race([window.api.repos.list(), timeout.promise])
          return {
            reposList: 'ok',
            count: Array.isArray(repos) ? repos.length : -1,
            errorCode: null,
            errorReason: null
          }
        } catch (error) {
          const source = error !== null && typeof error === 'object' ? error : {}
          const data = 'data' in source ? source.data : undefined
          const reason =
            'reason' in source
              ? source.reason
              : data !== null && typeof data === 'object' && 'reason' in data
                ? data.reason
                : undefined
          return {
            reposList: 'failed',
            count: -1,
            errorCode: pick('code' in source ? source.code : undefined, [
              'unauthorized',
              'forbidden',
              'method_not_found',
              'runtime_error'
            ]),
            errorReason: pick(reason, [
              'caller_not_allowed',
              'unauthorized',
              'forbidden',
              'device-revoked',
              'device-downgraded',
              'insecure-origin'
            ])
          }
        }
      })
      const webAuthDenials = await page
        .consoleMessages()
        .then((messages) => sanitizedWebAuthDenials(messages))
        .catch(() => [])
      const pageErrorCount = (await page.pageErrors()).length
      await info.attach('paired-web-diagnostics', {
        contentType: 'application/json',
        body: JSON.stringify(
          { path: sanitizedPathKind(page.url()), pageErrorCount, ui, probe, webAuthDenials },
          null,
          2
        )
      })
    })(),
    page
      .screenshot({
        timeout: 5_000,
        animations: 'disabled',
        mask: [page.getByLabel('Pairing URL or code')]
      })
      .then((body) => info.attach('paired-web-failure', { body, contentType: 'image/png' }))
  ])
}

export async function runPairedWebLocalModulesTest(
  fixtures: {
    electronApp: ElectronApplication
    registerPostElectronShutdownCleanup(cleanup: () => unknown): void
  },
  info: TestInfo
) {
  const { electronApp, registerPostElectronShutdownCleanup } = fixtures
  test.setTimeout(180_000)
  const quirkyPage = await electronApp.firstWindow({ timeout: TIMEOUT })
  await expectPackagedEntry(electronApp, quirkyPage, 'local-index.html')
  await quirkyPage.waitForLoadState('domcontentloaded')
  const driver = await createLocalModulesProductDriver(electronApp, quirkyPage)
  const source = await createLocalModulesFolder([TOOLBAR, SHARED_STYLE])
  registerPostElectronShutdownCleanup(source.dispose)
  const data = await createLocalModulesFolder([])
  registerPostElectronShutdownCleanup(data.dispose)
  const workspace = await addNotesFolder(quirkyPage, data)
  await openExplorer(quirkyPage)
  await expect(toolbarTitle(quirkyPage)).toHaveText(PROJECT)

  const appPath = await electronApp.evaluate(({ app }) => app.getAppPath())
  const installedRoot = join(`${appPath}.unpacked`, 'out', 'renderer')
  const installedFiles = readBundledWebClientFiles(installedRoot)
  if (!installedFiles) {
    throw new Error('The installed browser client has no pinned resource manifest')
  }

  const offer = await createRuntimeDesktopPairingOffer(quirkyPage)
  const web = await test.step('Launch the packaged paired web client', () =>
    launchPairedWebClient(electronApp, offer, { waitForWorkspace: false }))
  try {
    await test.step('Open the ordinary folder from the paired browser', async () => {
      const url = new URL('/web-index.html', offer.webClientUrl)
      await expect
        .poll(
          () => {
            const current = new URL(web.page.url())
            return {
              entry: `${current.origin}${current.pathname}`,
              clean: !current.hash && !current.search
            }
          },
          { timeout: TIMEOUT, message: 'the installed browser must consume its pairing link' }
        )
        .toEqual({ entry: url.href, clean: true })
      const response = await web.page.request.get(url.href, { timeout: TIMEOUT })
      expect(response.status(), 'the paired host must serve its packaged web document').toBe(200)
      expect(await response.text()).toBe(
        await readFile(join(installedRoot, 'web-index.html'), 'utf8')
      )
      await dismissObstructingNotifications(web.page)
      await openPairedFolder(web.page, workspace, data.root)
      await expectPairedWebIsStock(web.page, installedFiles)
    })
    // Exchange/authenticate the web offer before minting a second client's credential.
    const phone = pairMobileClient(await createDesktopMobilePairingOffer(quirkyPage))
    const phoneWorkspace = async () => {
      const { worktrees }: { worktrees: RuntimeWorktreePsSummary[] } = await phone.call(
        'worktree.ps',
        { limit: 200 }
      )
      return worktrees.find((row) => row.path === data.root)
    }
    try {
      expect(await phoneWorkspace()).toMatchObject({ worktreeId: workspace, path: data.root })
      const documents = await Promise.all(
        [quirkyPage, web.page].map((page) => page.evaluate(() => performance.timeOrigin))
      )
      const { directoryId, styleId } =
        await test.step('Activate the directory and CSS only on desktop', async () => {
          await writeFolderExplorerModules(source, 'paired isolation')
          await editSharedStyle(source, 'paired-isolation')
          const restoreApproval = await stubLocalModuleApproval(electronApp)
          try {
            const directoryId = bindingId(await driver.cli(['attach', DIRECTORY], source.root))
            const styleId = bindingId(await driver.cli(['attach', SHARED_STYLE], source.root))
            await expectConvergence(driver, ['index'])
            await expect(toolbarTitle(quirkyPage)).toHaveText(`${PROJECT} · paired isolation`, {
              timeout: TIMEOUT
            })
            await expect(toolbarTitle(quirkyPage)).toHaveCSS('z-index', '31415')
            await expect(toolbarTitle(quirkyPage)).toHaveCSS(LINKED_PROPERTY, 'linked')
            await expectFolderIcon(quirkyPage, 12)
            await expect(rootStyle(quirkyPage)).toHaveCSS(STYLE_PROPERTY, 'paired-isolation')
            return { directoryId, styleId }
          } finally {
            await restoreApproval()
          }
        })
      await test.step('Read the note in stock web and reject the phone snapshot while overrides are active', async () => {
        await expectPairedWebIsStock(web.page, installedFiles)
        await noteRow(web.page).dblclick({ timeout: TIMEOUT })
        await expectNotesEditor(web.page, NOTE_TEXT)
        await expectPairedWebIsStock(web.page, installedFiles)
        expect(await phoneWorkspace()).toMatchObject({ worktreeId: workspace, path: data.root })
        expect(await phone.request(LOCAL_MODULES_CHANNELS.snapshot)).toMatchObject({
          ok: false,
          error: { code: 'forbidden' }
        })
        await screenshot(web.page, info, 'packaged-local-paired-web-stock')
      })
      await driver.cli(['detach', directoryId])
      await driver.cli(['detach', styleId])
      await expectConvergence(driver, ['index'])
      expect(
        await Promise.all(
          [quirkyPage, web.page].map((page) => page.evaluate(() => performance.timeOrigin))
        )
      ).toEqual(documents)
      await expectHidden(electronApp)
    } finally {
      phone.dispose()
    }
  } catch (error) {
    await attachPairedWebFailure(web.page, info)
    throw error
  } finally {
    await web.dispose()
  }
}
