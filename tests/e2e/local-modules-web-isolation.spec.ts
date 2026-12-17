import type { Page, TestInfo } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import {
  NOTE_TEXT,
  PROJECT,
  TIMEOUT,
  addNotesFolder,
  createLocalModulesFolder,
  expectNotesEditor,
  noteRow,
  toolbarTitle
} from './helpers/local-modules-project'
import { attachPairedWebFailure, openPairedFolder } from './helpers/local-modules-paired-web'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedWebClient,
  type PairedWebClient
} from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'

test.use({ seedTestRepo: false, quirkyAppExtraArgs: ['--local-modules'] })

type SanitizedDenial = { phase: string; method: string }

const DENIAL_PHASES = {
  disconnected: true,
  connecting: true,
  handshaking: true,
  migrating: true,
  connected: true,
  'auth-failed': true
}
const SAFE_METHOD = /^[a-z][a-z0-9_.-]*$/i
const MAX_DENIALS = 20

async function attachSanitizedWebDenials(page: Page, info: TestInfo) {
  const messages = await page.consoleMessages().catch(() => [])
  const denials: SanitizedDenial[] = []
  for (const message of messages) {
    if (message.type() !== 'warning') {
      continue
    }
    let text: string
    try {
      text = message.text()
    } catch {
      continue
    }
    if (!text.startsWith('[web] Unauthorized response')) {
      continue
    }
    let raw: unknown
    try {
      raw = await message.args()[1]?.jsonValue()
    } catch {
      raw = undefined
    }
    const rawPhase =
      raw !== null && typeof raw === 'object' && 'phase' in raw ? raw.phase : undefined
    const rawMethod =
      raw !== null && typeof raw === 'object' && 'method' in raw ? raw.method : undefined
    const phase =
      typeof rawPhase === 'string' && Object.hasOwn(DENIAL_PHASES, rawPhase) ? rawPhase : 'unknown'
    const method =
      typeof rawMethod === 'string' && SAFE_METHOD.test(rawMethod) ? rawMethod : 'unknown'
    if (denials.some((denial) => denial.phase === phase && denial.method === method)) {
      continue
    }
    denials.push({ phase, method })
    if (denials.length >= MAX_DENIALS) {
      break
    }
  }
  for (const denial of denials) {
    console.log(`[web] denial phase=${denial.phase} method=${denial.method}`)
  }
  await info
    .attach('web-denials', {
      contentType: 'application/json',
      body: JSON.stringify(denials, null, 2)
    })
    .catch(() => undefined)
  return denials
}

test('paired web reads an ordinary folder without local modules bridge, loader, or local loader resources', async ({
  electronApp,
  quirkyPage,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  test.setTimeout(180_000)
  const folder = await createLocalModulesFolder([])
  registerPostElectronShutdownCleanup(folder.dispose)
  let web: PairedWebClient | undefined
  try {
    const workspace = await addNotesFolder(quirkyPage, folder)
    const desktopBridge = await quirkyPage.evaluate(() => Boolean(window.api.localModules))
    expect(desktopBridge, 'the real desktop must expose the local modules bridge').toBe(true)

    const offer = await createRuntimeDesktopPairingOffer(quirkyPage)
    web = await launchPairedWebClient(electronApp, offer, { waitForWorkspace: false })
    await openPairedFolder(web.page, workspace, folder.root)
    await expect(toolbarTitle(web.page)).toHaveText(PROJECT, { timeout: TIMEOUT })

    await noteRow(web.page).dblclick({ timeout: TIMEOUT })
    await expectNotesEditor(web.page, NOTE_TEXT)

    const isolation = await web.page.evaluate(() => ({
      bridge: Boolean(window.api.localModules),
      loader: Reflect.has(globalThis, '__quirkyLocalModules'),
      localResourceCount: performance
        .getEntriesByType('resource')
        .filter(
          (entry) =>
            entry.name.startsWith('quirky-local-module:') || entry.name.includes('/local-assets/')
        ).length
    }))
    expect(isolation, 'paired web must stay stock').toEqual({
      bridge: false,
      loader: false,
      localResourceCount: 0
    })

    const denials = await attachSanitizedWebDenials(web.page, testInfo)
    expect(denials, 'paired web must not log an authorization denial').toEqual([])
  } catch (error) {
    if (web) {
      await attachSanitizedWebDenials(web.page, testInfo)
      await attachPairedWebFailure(web.page, testInfo)
    }
    throw error
  } finally {
    await web?.dispose()
  }
})
