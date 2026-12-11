import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import {
  _electron as electron,
  type ElectronApplication,
  type Page,
  type TestInfo
} from '@stablyai/playwright-test'
import type { RuntimePairingReach } from '../../../src/shared/runtime-pairing-reach'

import { getE2ECompletedOnboardingProfile } from './e2e-completed-onboarding-profile'
import { getQuirkyElectronLaunchArgs } from './electron-launch-args'
import { cleanupE2EDaemons, closeElectronAppForE2E } from './electron-process-shutdown'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from './electron-home-isolation'
import { retryTransientMainEvaluate } from './electron-main-evaluate-retry'
import { forwardElectronProcessLogs } from './quirky-app'
import {
  replaceRuntimePairingInPlace,
  type SameIdPairingReplacement
} from './nested-runtime-same-id-pairing'
import { createPairedWebClientUrl, type PairedWebClientOptions } from './paired-web-client-url'
import { selectPairedRuntimeEnvironment } from './paired-client-runtime-environment'
import {
  launchElectronWithoutFocusEmulation,
  type ElectronTestDriver
} from './electron-without-focus-emulation'

export { rePairPairedElectronClient } from './paired-client-runtime-environment'

export type { SameIdPairingReplacement } from './nested-runtime-same-id-pairing'

export type PairedElectronClient<App extends ElectronTestDriver = ElectronApplication> = {
  app: App
  page: Page
  environmentId: string
  captureDirectSshAttempts: () => Promise<void>
  /** Closes the app AND deletes the profile. For a restart, use `quitPreservingProfile`. */
  dispose: () => Promise<void>
  /** Quit for a relaunch on the same profile: everything `dispose` does except `removeProfile`.
   *  Why named rather than left to callers: composing it wrong is silent and expensive. Calling
   *  `dispose` and relaunching with `reuseUserDataDir` yields a FIRST RUN on an empty profile, so
   *  every persistence assertion after it reads empty and looks exactly like data loss — that
   *  produced a phantom data-loss report once. Reaching for a bare `app.close()` instead hangs:
   *  it lacks the timeout and force-kill fallback that `closeElectronAppForE2E` wraps around it. */
  quitPreservingProfile: () => Promise<void>
  getDirectSshAttemptTargetIds: () => Promise<string[]>
  installDirectSshAttemptProbe: () => Promise<void>
  replacePairingInPlace: (offer: RuntimeDesktopPairingOffer) => Promise<SameIdPairingReplacement>
  /** Profile directory backing this client. Pass it to `reuseUserDataDir` to relaunch the same device. */
  userDataDir: string
}

export type RuntimeDesktopPairingOffer = {
  pairingUrl: string
  webClientUrl?: string
}

export type PairedWebClient = {
  page: Page
  dispose: () => Promise<void>
}

const DIRECT_SSH_PROBE_CANARY_TARGET_ID = '__quirky_e2e_direct_ssh_probe_canary__'

function readDirectSshAttemptTargetIds(probePath: string): string[] {
  try {
    return readFileSync(probePath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string)
  } catch {
    return []
  }
}

async function removeProfile(userDataDir: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(userDataDir, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt === 4) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
    }
  }
}

export async function createRuntimeDesktopPairingOffer(
  hubPage: Page,
  reach?: RuntimePairingReach
): Promise<RuntimeDesktopPairingOffer> {
  return hubPage.evaluate(async (reach) => {
    const offer = await window.api.mobile.getRuntimePairingUrl({
      address: '127.0.0.1',
      rotate: true,
      reach
    })
    if (!offer.available || !offer.pairingUrl) {
      throw new Error('HUB runtime did not provide a desktop pairing URL')
    }
    return {
      pairingUrl: offer.pairingUrl,
      ...(offer.webClientUrl ? { webClientUrl: offer.webClientUrl } : {})
    }
  }, reach)
}

/** The phone QR a desktop shows in Settings, minted over LAN. */
export async function createDesktopMobilePairingOffer(
  desktopPage: Page
): Promise<RuntimeDesktopPairingOffer> {
  return desktopPage.evaluate(async () => {
    const offer = await window.api.mobile.getPairingQR({
      address: '127.0.0.1'
    })
    if (!offer.available) {
      throw new Error(`Desktop did not mint a mobile pairing offer: ${JSON.stringify(offer)}`)
    }
    return { pairingUrl: offer.pairingUrl }
  })
}

export async function launchPairedWebClient(
  hubApp: ElectronApplication,
  offer: RuntimeDesktopPairingOffer,
  options: PairedWebClientOptions = {}
): Promise<PairedWebClient> {
  if (!offer.webClientUrl) {
    throw new Error('HUB runtime did not provide a paired web client URL')
  }
  const clientUrl = createPairedWebClientUrl(offer.webClientUrl, options)
  let page: Page | undefined
  const pagePromise = hubApp.waitForEvent('window').then((candidate) => (page = candidate))
  try {
    await hubApp.evaluate(
      async ({ BrowserWindow }, { partition, url }) => {
        const clientWindow = new BrowserWindow({
          height: 1200,
          show: false,
          width: 1440,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            partition,
            sandbox: true
          }
        })
        await clientWindow.loadURL(url).catch((error) => {
          clientWindow.destroy()
          throw error
        })
      },
      {
        partition: `e2e-nested-runtime-web-${randomUUID()}`,
        url: clientUrl
      }
    )
    page = await pagePromise
    if (options.waitForWorkspace !== false) {
      await page.locator('[data-worktree-sidebar]').waitFor({ state: 'visible', timeout: 30_000 })
    }
    return { page, dispose: () => page?.close() ?? Promise.resolve() }
  } catch (error) {
    void pagePromise.catch(() => undefined)
    await page?.close().catch(() => undefined)
    throw error
  }
}

type PairedElectronLaunchOptions = {
  extraEnv?: Record<string, string>
  reuseUserDataDir?: string
}

export async function launchPairedElectronClient(
  offer: RuntimeDesktopPairingOffer,
  testInfo: TestInfo,
  name: string,
  // reuseUserDataDir relaunches on an existing profile, so its stored pairing credential — and
  // therefore its pairedDeviceId — survives the restart, as it does for a real force-quit reopen.
  options: PairedElectronLaunchOptions = {}
): Promise<PairedElectronClient> {
  return launchPairedDesktop(offer, testInfo, name, options, (launch) => electron.launch(launch))
}

export function launchPairedElectronClientWithoutFocusEmulation(
  offer: RuntimeDesktopPairingOffer,
  testInfo: TestInfo,
  name: string,
  extraEnv: Record<string, string>
): Promise<PairedElectronClient<ElectronTestDriver>> {
  return launchPairedDesktop(
    offer,
    testInfo,
    name,
    { extraEnv },
    launchElectronWithoutFocusEmulation
  )
}

async function launchPairedDesktop<App extends ElectronTestDriver>(
  offer: RuntimeDesktopPairingOffer,
  testInfo: TestInfo,
  name: string,
  options: PairedElectronLaunchOptions,
  launch: (options: { args: string[]; env: Record<string, string> }) => Promise<App>
): Promise<PairedElectronClient<App>> {
  const reusedProfile = options.reuseUserDataDir !== undefined
  const userDataDir =
    options.reuseUserDataDir ?? mkdtempSync(path.join(os.tmpdir(), 'quirky-e2e-paired-desktop-'))
  const directSshProbePath = path.join(userDataDir, 'forbidden-local-ssh-connects.jsonl')
  if (!reusedProfile) {
    writeFileSync(
      path.join(userDataDir, 'quirky-data.json'),
      `${JSON.stringify(getE2ECompletedOnboardingProfile(), null, 2)}\n`
    )
  }
  const { ELECTRON_RUN_AS_NODE: _unused, ...cleanEnv } = process.env
  void _unused
  const homeIsolation = createElectronHomeIsolation({
    inheritedEnv: cleanEnv,
    launchEnv: {},
    extraEnv: options.extraEnv ?? {},
    userDataDir
  })
  const mainPath = path.join(process.cwd(), 'out', 'main', 'index.js')
  const app = await launch({
    args: getQuirkyElectronLaunchArgs(mainPath, false),
    env: {
      ...homeIsolation.env,
      NODE_ENV: 'development',
      QUIRKY_E2E_HEADLESS: '1',
      QUIRKY_E2E_FORBID_LOCAL_SSH_CONNECT_PROBE: directSshProbePath
    }
  })

  // Why before the home assert: forwarding starts here, so a client that fails during startup
  // otherwise reaches CI as a bare Playwright error with none of its own output attached.
  forwardElectronProcessLogs(app, testInfo)
  try {
    assertElectronResolvedIsolatedHome(
      await retryTransientMainEvaluate(() =>
        app.evaluate(({ app: electronApp }) => electronApp.getPath('home'))
      ),
      homeIsolation
    )
    const page = await app.firstWindow({ timeout: 120_000 })
    await page.waitForLoadState('domcontentloaded')
    await page.waitForFunction(() => Boolean(window.__store), null, { timeout: 30_000 })
    await page.waitForFunction(
      () => window.__store?.getState().workspaceSessionReady === true,
      null,
      { timeout: 30_000 }
    )
    const canaryBlocked = await page.evaluate(async (targetId) => {
      try {
        await window.api.ssh.connect({ targetId })
        return false
      } catch (error) {
        return String(error).includes('e2e_forbidden_local_ssh_connect')
      }
    }, DIRECT_SSH_PROBE_CANARY_TARGET_ID)
    if (
      !canaryBlocked ||
      !readDirectSshAttemptTargetIds(directSshProbePath).includes(DIRECT_SSH_PROBE_CANARY_TARGET_ID)
    ) {
      throw new Error('Paired-client direct SSH probe did not intercept its canary attempt')
    }

    const environmentId = await selectPairedRuntimeEnvironment(page, {
      name,
      pairingUrl: offer.pairingUrl,
      reusedProfile
    })
    const captureDirectSshAttempts = async (): Promise<void> => {}
    const replacePairingInPlace = async (
      replacementOffer: RuntimeDesktopPairingOffer
    ): Promise<SameIdPairingReplacement> =>
      replaceRuntimePairingInPlace({
        environmentId: client.environmentId,
        page,
        pairingUrl: replacementOffer.pairingUrl,
        userDataDir
      })

    const client: PairedElectronClient<App> = {
      app,
      page,
      environmentId,
      captureDirectSshAttempts,
      dispose: async () => {
        await closeElectronAppForE2E(app)
        await cleanupE2EDaemons(userDataDir)
        await removeProfile(userDataDir)
      },
      quitPreservingProfile: async () => {
        await closeElectronAppForE2E(app)
        await cleanupE2EDaemons(userDataDir)
      },
      getDirectSshAttemptTargetIds: async () => {
        return readDirectSshAttemptTargetIds(directSshProbePath).filter(
          (targetId) => targetId !== DIRECT_SSH_PROBE_CANARY_TARGET_ID
        )
      },
      installDirectSshAttemptProbe: async () => {},
      replacePairingInPlace,
      userDataDir
    }
    return client
  } catch (error) {
    await closeElectronAppForE2E(app)
    await cleanupE2EDaemons(userDataDir)
    await removeProfile(userDataDir)
    throw error
  }
}
