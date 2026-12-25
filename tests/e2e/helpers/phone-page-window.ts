import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'

export const PHONE_PAGE_HOST_ID = 'phone-page-host'

export type PhonePage = {
  page: Page
  /** Every request the page has sent, oldest first. */
  requests: () => Promise<{ method: string; params: unknown }[]>
  /** Every one-way notice the page has sent the app, oldest first. */
  notices: () => Promise<{ name: string; key?: string; value?: string | null }[]>
  /** Changes what the host answers `method` from now on. */
  answer: (method: string, result: unknown) => Promise<void>
  close: () => Promise<void>
}

/**
 * The built phone page (out/mobile-web) on this host's workspace list, in a window that never
 * shows. Only the app around the page and the host behind it are scripted.
 */
export async function openPhonePage(
  app: ElectronApplication,
  options: {
    size: { width: number; height: number }
    replies: Record<string, unknown>
    laterStorage?: Record<string, string>
  }
): Promise<PhonePage> {
  // Playwright compiles a static import to CommonJS, which cannot read this module's `import.meta`.
  const {
    createBundleServer,
    installShellDouble,
    readBridgeFaultGrant,
    readBridgeProtocolVersion,
    readShellCsp
  } = await import('../../../config/scripts/mobile-web-app-render-harness.mjs')
  // The app's own window opens after launch, so it must not be taken for the page's.
  await app.firstWindow({ timeout: 120_000 })
  const { server, origin } = await createBundleServer({
    outDir: path.join(process.cwd(), 'out', 'mobile-web'),
    cspHeader: await readShellCsp(),
    documentHeaders: undefined,
    transformChunk: undefined,
    handleRequest: undefined
  })
  const [page] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(
      async ({ BrowserWindow }, { size, partition }) => {
        const win = new BrowserWindow({
          ...size,
          useContentSize: true,
          show: false,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            // A hidden window otherwise stops the frames that layout events and drawers wait on.
            backgroundThrottling: false,
            partition
          }
        })
        await win.loadURL('about:blank')
      },
      { size: options.size, partition: `phone-page-${randomUUID()}` }
    )
  ])
  const close = async () => {
    await page.close()
    server.close()
  }
  try {
    await page.setViewportSize(options.size)
    await page.addInitScript(installShellDouble, {
      version: await readBridgeProtocolVersion(),
      sessionId: 'phone-page-session',
      buildId: 'phone-page-build',
      route: { pathname: `/h/${PHONE_PAGE_HOST_ID}` },
      host: {
        id: PHONE_PAGE_HOST_ID,
        name: 'Studio Mac',
        endpoint: 'ws://phone-page',
        lastConnected: 1
      },
      storage: {},
      laterStorage: options.laterStorage ?? {},
      faultGrant: await readBridgeFaultGrant(),
      grants: [await readBridgeFaultGrant(), 'navigate', 'storage'],
      replies: options.replies
    })
    await page.goto(`${origin}/`, { waitUntil: 'load' })
  } catch (error) {
    await close()
    throw error
  }
  return {
    page,
    requests: () => page.evaluate(() => Reflect.get(globalThis, '__quirkyRenderCheckRequests')),
    notices: () => page.evaluate(() => Reflect.get(globalThis, '__quirkyRenderCheckNotifies')),
    answer: (method, result) =>
      page.evaluate(
        ([name, value]) => {
          Reflect.set(Reflect.get(globalThis, '__quirkyRenderCheckReplies'), name, value)
        },
        [method, result] as const
      ),
    close
  }
}
