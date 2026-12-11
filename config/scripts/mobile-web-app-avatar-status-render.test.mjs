import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildMobileWebAppBundle } from './build-mobile-web-app-bundle.mjs'
import { mobileWebAppDependenciesPresent } from './mobile-web-app-bundle-dependencies.mjs'
import { MOBILE_WEB_APP_ROUTE_ROOT } from './mobile-web-app-route-manifest.mjs'
import {
  createBundleServer,
  installShellDouble,
  projectDir,
  readBridgeFaultGrant,
  readBridgeProtocolVersion,
  readShellCsp,
  waitForRecordedRequests
} from './mobile-web-app-render-harness.mjs'
import { LAYOUT_SOURCE } from './mobile-web-app-terminal-probe-route.mjs'

const ROUTE = `/${MOBILE_WEB_APP_ROUTE_ROOT}/avatar-status-probe`
const HOST = {
  id: 'fixture-avatar',
  name: 'Fixture Avatar',
  endpoint: 'ws://fixture',
  lastConnected: 1
}
const THREAD = { sessionId: 'avatar-session', tabId: 'avatar-tab', worktreeId: 'folder:home' }
const OWNER_LINE = 'Owner transcript fixture for this Avatar session'
const DRAFT = 'A draft to keep on this phone'
const UNKNOWN = "Can't verify the avatar's status. Connect to your Mac to send messages."
const DOWN = 'The avatar is switched off. Things that need you arrive directly.'
const TRANSCRIPT = 'agentSession.subscribe'
const executablePath = process.env.QUIRKY_MOBILE_WEB_RENDER_BROWSER
const screenshotDir = process.env.QUIRKY_AVATAR_STATUS_SCREENSHOTS
const renderAvailable = Boolean(executablePath) || mobileWebAppDependenciesPresent()
const describeRender = renderAvailable ? describe : describe.skip

const cursor = { epoch: 'avatar-epoch', sequence: 1 }
const snapshot = {
  type: 'snapshot',
  sessionId: THREAD.sessionId,
  fence: 1,
  page: {
    sessionId: THREAD.sessionId,
    epoch: cursor.epoch,
    fence: 1,
    direction: 'before',
    items: [
      {
        itemId: 'owner-message',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: OWNER_LINE }] }
      }
    ],
    removedItemIds: [],
    submissions: [],
    window: { oldest: cursor, newest: cursor, nextCursor: cursor },
    liveCursor: cursor,
    hasOlder: false,
    hasNewer: false
  }
}

function ownerState(disabled) {
  return {
    session: {
      status: disabled ? 'down' : 'running',
      downReason: disabled ? 'disabled' : null,
      sessionId: disabled ? null : THREAD.sessionId,
      providerSessionId: null,
      tabId: disabled ? null : THREAD.tabId,
      homeWorkspaceKey: THREAD.worktreeId,
      engine: 'claude',
      fallbackUntil: null,
      restarts: [],
      turnOriginsByTurnId: {},
      pendingWakes: {},
      updatedAt: 1
    },
    needsYou: 0,
    items: []
  }
}

let scratch
let served
let browser
let version
let faultGrant

beforeAll(async () => {
  if (!renderAvailable) {
    return
  }
  scratch = await mkdtemp(join(tmpdir(), 'quirky-mobile-avatar-status-'))
  const appDir = join(scratch, 'app')
  const routes = join(appDir, MOBILE_WEB_APP_ROUTE_ROOT)
  const mobileSrc = join(projectDir, 'mobile', 'src')
  await mkdir(routes, { recursive: true })
  await writeFile(join(routes, '_layout.tsx'), LAYOUT_SOURCE)
  await writeFile(
    join(routes, 'avatar-status-probe.tsx'),
    `
import { AvatarScreen } from ${JSON.stringify(join(mobileSrc, 'avatar/AvatarScreen'))}
import { useHostClient } from ${JSON.stringify(join(mobileSrc, 'transport/host-client-hooks'))}

const hostId = ${JSON.stringify(HOST.id)}
const pairedHostIds = [hostId]
const hostCapabilities = []
const ignoreNavigation = () => {}

export default function AvatarStatusProbe() {
  const { client, state } = useHostClient(hostId)
  return (
    <AvatarScreen
      hostId={hostId}
      client={client}
      connState={state}
      hostCapabilities={hostCapabilities}
      pairedHostIds={pairedHostIds}
      onOpenRules={ignoreNavigation}
      onOpenHref={ignoreNavigation}
    />
  )
}
`
  )
  const built = await buildMobileWebAppBundle({
    appDir,
    outDir: join(scratch, 'bundle'),
    pageRoutes: [{ pathname: ROUTE, grants: [] }]
  })
  version = await readBridgeProtocolVersion()
  faultGrant = await readBridgeFaultGrant()
  served = await createBundleServer({ outDir: built.outDir, cspHeader: await readShellCsp() })
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true })
  }
}, 240_000)

afterAll(async () => {
  await browser?.close()
  served?.server.close()
  if (scratch) {
    await rm(scratch, { recursive: true, force: true })
  }
})

async function openPage(disabled = false) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    colorScheme: 'light'
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== served.origin) {
      errors.push(`Off-origin request: ${request.url()}`)
    }
  })
  await page.addInitScript(installShellDouble, {
    version,
    faultGrant,
    sessionId: 'avatar-status-render-session',
    buildId: 'avatar-status-render-fixture',
    host: HOST,
    storage: {},
    route: { pathname: ROUTE, params: {} },
    pageRoutes: [ROUTE],
    replies: {
      'avatar.state': ownerState(disabled),
      'avatar.thread': THREAD,
      'agentSession.hold': {}
    },
    streams: [TRANSCRIPT]
  })
  await page.goto(`${served.origin}/`, { waitUntil: 'domcontentloaded' })
  return { page, errors }
}

async function setConnection(page, state) {
  await page.evaluate(
    ({ version, state }) => {
      globalThis.quirkyBridge.onmessage({
        data: JSON.stringify({
          v: version,
          type: 'state',
          connection: {
            state,
            reconnectAttempt: 0,
            lastConnectedAt: 1,
            lastInboundAt: 1,
            generation: 0
          }
        })
      })
    },
    { version, state }
  )
}

async function showOwnerTranscript(page) {
  await page.waitForFunction(
    (method) => globalThis.__quirkyRenderCheckSubscribes.some((entry) => entry.method === method),
    TRANSCRIPT
  )
  const emitted = await page.evaluate(
    ({ method, snapshot }) => {
      const stream = globalThis.__quirkyRenderCheckSubscribes.find(
        (entry) => entry.method === method
      )
      return globalThis.__quirkyRenderCheckEmitEvent(stream.id, snapshot)
    },
    { method: TRANSCRIPT, snapshot }
  )
  expect(emitted).toBe('posted')
  await page.getByText(OWNER_LINE, { exact: true }).waitFor()
}

async function capture(page, name) {
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, `avatar-phone-${name}.png`) })
  }
}

async function expectUnknown(page) {
  await page.getByText(UNKNOWN, { exact: true }).waitFor()
  expect(await page.getByText(/isn't running|switched off|arrive directly/i).count()).toBe(0)
  expect(await page.getByRole('alert').filter({ hasText: UNKNOWN }).count()).toBe(0)
}

async function expectInert(page, errors) {
  const { faults, writes } = await page.evaluate(() => ({
    faults: globalThis.__quirkyRenderCheckFaults,
    writes: globalThis.__quirkyRenderCheckRequests.filter(({ method }) =>
      /^(agentSession\.(send|conversationCommand)|avatar\.(answer|reopen))$/.test(method)
    )
  }))
  expect(faults).toEqual([])
  expect(writes).toEqual([])
  expect(errors).toEqual([])
}

describeRender('phone Avatar status in a real browser', () => {
  it('locks the existing Avatar composer on lost contact and restores it when the owner reconnects', async () => {
    const { page, errors } = await openPage()
    try {
      await waitForRecordedRequests(page, ['avatar.state', 'avatar.thread'])
      await showOwnerTranscript(page)
      const composer = page.getByPlaceholder('Message Claude', { exact: true })
      const send = page.getByLabel('Send message', { exact: true })
      const sendLock = () => send.getAttribute('aria-disabled')
      await composer.fill(DRAFT)
      await expect.poll(sendLock).not.toBe('true')

      for (const state of ['disconnected', 'reconnecting', 'auth-failed']) {
        await setConnection(page, state)
        await expectUnknown(page)
        await expect.poll(sendLock).toBe('true')
        await send.click()
        expect(await page.getByPlaceholder('Sending unavailable').inputValue()).toBe(DRAFT)
        await capture(page, state)
      }

      await setConnection(page, 'connected')
      await expect.poll(sendLock).not.toBe('true')
      expect(await composer.inputValue()).toBe(DRAFT)
      expect(await page.getByText(UNKNOWN, { exact: true }).count()).toBe(0)
      await capture(page, 'recovered')
      await expectInert(page, errors)
    } finally {
      await page.close()
    }
  }, 60_000)

  it('shows confirmed down only while the host is connected', async () => {
    const { page, errors } = await openPage(true)
    try {
      await page.getByRole('alert').getByText(DOWN, { exact: true }).waitFor()
      await page.getByText("The avatar isn't running.", { exact: true }).waitFor()
      expect(await page.getByLabel('Send message', { exact: true }).count()).toBe(0)
      await capture(page, 'confirmed-down')

      await setConnection(page, 'disconnected')
      await expectUnknown(page)
      await page.getByText('Avatar status not verified.', { exact: true }).waitFor()
      expect(await page.getByLabel('Send message', { exact: true }).count()).toBe(0)
      await capture(page, 'disconnected-after-down')
      await expectInert(page, errors)
    } finally {
      await page.close()
    }
  }, 60_000)
})
