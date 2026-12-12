import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { buildMobileWebAppBundle } from './build-mobile-web-app-bundle.mjs'
import { mobileWebAppDependenciesPresent } from './mobile-web-app-bundle-dependencies.mjs'
import { MOBILE_WEB_APP_ROUTE_ROOT } from './mobile-web-app-route-manifest.mjs'
import {
  createBundleServer,
  installShellDouble,
  projectDir,
  readBridgeFaultGrant,
  readBridgeProtocolVersion,
  readShellCsp
} from './mobile-web-app-render-harness.mjs'
import { LAYOUT_SOURCE } from './mobile-web-app-terminal-probe-route.mjs'

/**
 * The phone shows the owning host's Claude cache deadline for the active tab on the real page,
 * counting down under a controlled clock and showing nothing for a tab the host did not vouch for
 * or a connection that is not live.
 */

const ROUTE = `/${MOBILE_WEB_APP_ROUTE_ROOT}/prompt-cache-countdown-probe`
const START = 1_900_000_000_000
const DEADLINE = START + 65_000
const bundles = mobileWebAppDependenciesPresent()
const describeRender = bundles ? describe : describe.skip

function probeRouteSource({ countdownModule, deadlineModule }) {
  return `import { Text, View } from 'react-native'
import { PromptCacheCountdown } from ${JSON.stringify(countdownModule)}
import { activeTabCacheDeadline } from ${JSON.stringify(deadlineModule)}

const vouched = { type: 'terminal', id: 't', title: 'Claude', terminal: 'h', isActive: true, promptCacheExpiresAt: ${DEADLINE} }
const unvouched = { ...vouched, promptCacheExpiresAt: undefined }
const cases = [
  ['connected', vouched, 'connected'],
  ['reconnecting', vouched, 'reconnecting'],
  ['older-host', unvouched, 'connected']
]

export default function PromptCacheCountdownProbeRoute() {
  globalThis.__quirkyPromptCacheProbe = true
  return (
    <View style={{ padding: 24, gap: 12 }}>
      {cases.map(([id, tab, state]) => {
        const deadline = activeTabCacheDeadline(tab, state)
        return (
          <View key={id} nativeID={id}>
            <Text>{id}</Text>
            {deadline !== undefined ? <PromptCacheCountdown expiresAt={deadline} style={{}} /> : null}
          </View>
        )
      })}
    </View>
  )
}
`
}

let browser = null
let origin = null
let scratch = null
let server = null

beforeAll(async () => {
  if (!bundles) {
    return
  }
  const cspHeader = await readShellCsp()
  scratch = await mkdtemp(join(tmpdir(), 'quirky-mobile-web-prompt-cache-'))
  const appDir = join(scratch, 'app')
  const routeDir = join(appDir, MOBILE_WEB_APP_ROUTE_ROOT)
  await mkdir(routeDir, { recursive: true })
  await writeFile(join(routeDir, '_layout.tsx'), LAYOUT_SOURCE)
  await writeFile(
    join(routeDir, 'prompt-cache-countdown-probe.tsx'),
    probeRouteSource({
      countdownModule: join(projectDir, 'mobile', 'src', 'components', 'PromptCacheCountdown'),
      deadlineModule: join(projectDir, 'mobile', 'src', 'session', 'mobile-session-cache-deadline')
    })
  )
  const built = await buildMobileWebAppBundle({
    appDir,
    outDir: join(scratch, 'bundle'),
    pageRoutes: [{ pathname: ROUTE, grants: [] }]
  })
  const served = await createBundleServer({ outDir: built.outDir, cspHeader })
  server = served.server
  origin = served.origin
  const executablePath = process.env.QUIRKY_MOBILE_WEB_RENDER_BROWSER
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
}, 600_000)

afterAll(async () => {
  await browser?.close()
  server?.close()
  if (scratch) {
    await rm(scratch, { recursive: true, force: true })
  }
})

describeRender('the phone cache countdown on the page', () => {
  it('counts the vouched deadline down and shows nothing otherwise', async () => {
    const faultGrant = await readBridgeFaultGrant()
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    const errors = []
    page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message}`))
    await page.clock.install({ time: START })
    await page.addInitScript(installShellDouble, {
      version: await readBridgeProtocolVersion(),
      sessionId: 'prompt-cache-session',
      buildId: 'prompt-cache-build',
      route: { pathname: ROUTE, params: {} },
      host: { id: 'cache-host', name: 'Cache Host', endpoint: 'ws://cache', lastConnected: 1 },
      storage: {},
      faultGrant,
      grants: [faultGrant],
      pageRoutes: [ROUTE],
      replies: {}
    })
    await page.goto(`${origin}/`, { waitUntil: 'load' })
    await page.waitForFunction(
      () =>
        globalThis.__quirkyPromptCacheProbe !== undefined ||
        (globalThis.__quirkyRenderCheckFaults ?? []).length > 0,
      { timeout: 60_000, polling: 100 }
    )
    expect(await page.evaluate(() => globalThis.__quirkyRenderCheckFaults ?? [])).toEqual([])
    const text = (id) => page.locator(`#${id}`).innerText()
    // The clock flows until paused, so fix it first and derive each reading from the page's own time.
    const now = () => page.evaluate(() => Date.now())
    await page.clock.pauseAt((await now()) + 1_000)
    const clockAt = async () => {
      const seconds = Math.ceil((DEADLINE - (await now())) / 1_000)
      return `Cache ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
    }

    await page.clock.runFor(2_000)
    const first = await clockAt()
    expect(await text('connected')).toContain(first)
    await page.clock.runFor(5_000)
    const second = await clockAt()
    expect(second).not.toBe(first)
    expect(await text('connected')).toContain(second)
    expect(await text('reconnecting')).not.toContain('Cache')
    expect(await text('older-host')).not.toContain('Cache')
    await page.clock.runFor(DEADLINE - (await now()) + 2_000)
    expect(await text('connected')).not.toContain('Cache')
    expect(errors).toEqual([])
    await page.close()
  }, 300_000)
})
