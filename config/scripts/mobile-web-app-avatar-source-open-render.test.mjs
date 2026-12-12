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
  readShellCsp
} from './mobile-web-app-render-harness.mjs'
import { LAYOUT_SOURCE } from './mobile-web-app-terminal-probe-route.mjs'

const ROUTE = `/${MOBILE_WEB_APP_ROUTE_ROOT}/avatar-source-open-probe`
const HOST = {
  id: 'fixture-avatar',
  name: 'Fixture Avatar',
  endpoint: 'ws://fixture',
  lastConnected: 1
}
const THREAD = { sessionId: 'avatar-session', tabId: 'avatar-tab', worktreeId: 'folder:home' }
const HINT = "This phone can't open it from here. Open it on the host it came from."
const LEDGER = 'needsYou.subscribe'
const executablePath = process.env.QUIRKY_MOBILE_WEB_RENDER_BROWSER
const screenshotDir = process.env.QUIRKY_AVATAR_SOURCE_SCREENSHOTS
const renderAvailable = Boolean(executablePath) || mobileWebAppDependenciesPresent()
const describeRender = renderAvailable ? describe : describe.skip

function ownerItem(fields) {
  return {
    remoteItemId: null,
    summary: null,
    originalText: fields.title,
    floor: null,
    blocked: true,
    informational: false,
    directNotice: null,
    deadlineAt: 4_000_000_000_000,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: 1,
    updatedAt: 1,
    ...fields
  }
}

const ITEMS = [
  ownerItem({
    id: 'itm-this-host-decision',
    hostId: 'local',
    kind: 'workstream-decision',
    source: { kind: 'workstream-decision', id: 'dec-one', workstreamId: 'ws-one' },
    title: 'Decision held on this host',
    holdKey: 'wsdec:ws-one:dec-one'
  }),
  ownerItem({
    id: 'itm-other-owner-decision',
    hostId: 'runtime:other-owner',
    kind: 'workstream-decision',
    source: { kind: 'workstream-decision', id: 'dec-one', workstreamId: 'ws-one' },
    title: 'Decision held by another owner',
    holdKey: 'wsdec:ws-one:dec-one:other'
  }),
  ownerItem({
    id: 'itm-legacy-decision',
    hostId: 'local',
    kind: 'workstream-decision',
    source: { kind: 'workstream-decision', id: 'dec-legacy' },
    title: 'Legacy decision without a workstream',
    holdKey: 'wsdec:legacy'
  }),
  ownerItem({
    id: 'itm-this-host-watcher',
    hostId: 'local',
    kind: 'heimdall-approval',
    source: { kind: 'watcher', id: 'watcher-one' },
    title: 'Watcher held on this host',
    holdKey: 'heimdall:watcher-one:review'
  }),
  ownerItem({
    id: 'itm-other-owner-watcher',
    hostId: 'runtime:other-owner',
    kind: 'heimdall-approval',
    source: { kind: 'watcher', id: 'watcher-one' },
    title: 'Watcher held by another owner',
    holdKey: 'heimdall:watcher-one:review:other'
  })
]

function ownerState() {
  return {
    session: {
      status: 'running',
      downReason: null,
      sessionId: THREAD.sessionId,
      providerSessionId: null,
      tabId: THREAD.tabId,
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
  scratch = await mkdtemp(join(tmpdir(), 'quirky-mobile-avatar-source-open-'))
  const appDir = join(scratch, 'app')
  const routes = join(appDir, MOBILE_WEB_APP_ROUTE_ROOT)
  const mobileSrc = join(projectDir, 'mobile', 'src')
  await mkdir(routes, { recursive: true })
  await writeFile(join(routes, '_layout.tsx'), LAYOUT_SOURCE)
  await writeFile(
    join(routes, 'avatar-source-open-probe.tsx'),
    `
import { AvatarScreen } from ${JSON.stringify(join(mobileSrc, 'avatar/AvatarScreen'))}
import { useHostClient } from ${JSON.stringify(join(mobileSrc, 'transport/host-client-hooks'))}

const hostId = ${JSON.stringify(HOST.id)}
const pairedHostIds = [hostId]
const hostCapabilities = []
const ignoreNavigation = () => {}
globalThis.__quirkyOpenedHrefs = []
const recordHref = (href) => globalThis.__quirkyOpenedHrefs.push(href)

export default function AvatarSourceOpenProbe() {
  const { client, state } = useHostClient(hostId)
  return (
    <AvatarScreen
      hostId={hostId}
      client={client}
      connState={state}
      hostCapabilities={hostCapabilities}
      pairedHostIds={pairedHostIds}
      onOpenRules={ignoreNavigation}
      onOpenHref={recordHref}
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

async function openPage() {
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
    sessionId: 'avatar-source-open-render-session',
    buildId: 'avatar-source-open-render-fixture',
    host: HOST,
    storage: {},
    route: { pathname: ROUTE, params: {} },
    pageRoutes: [ROUTE],
    replies: {
      'avatar.state': ownerState(),
      'avatar.thread': THREAD,
      'agentSession.hold': {},
      'status.get': { capabilities: ['needs-you.v1'], appVersion: '1.0.0' },
      'needsYou.snapshot': { items: [], hostLabel: HOST.name }
    },
    streams: ['agentSession.subscribe', LEDGER]
  })
  await page.goto(`${served.origin}/`, { waitUntil: 'domcontentloaded' })
  return { page, errors }
}

async function publishLedger(page) {
  await page.waitForFunction(() =>
    globalThis.__quirkyRenderCheckRequests.some(({ method }) => method === 'avatar.state')
  )
  await page.evaluate((frameVersion) => {
    globalThis.quirkyBridge.onmessage({
      data: JSON.stringify({
        v: frameVersion,
        type: 'state',
        connection: {
          state: 'connected',
          reconnectAttempt: 0,
          lastConnectedAt: 1,
          lastInboundAt: 1,
          generation: 0
        }
      })
    })
  }, version)
  try {
    await page.waitForFunction(
      (method) => globalThis.__quirkyRenderCheckSubscribes.some((entry) => entry.method === method),
      LEDGER,
      { timeout: 15_000 }
    )
  } catch (error) {
    const seen = await page.evaluate(() => ({
      requests: globalThis.__quirkyRenderCheckRequests.map(({ method }) => method),
      subscribes: globalThis.__quirkyRenderCheckSubscribes.map(({ method }) => method)
    }))
    throw new Error(`${LEDGER} never opened: ${JSON.stringify(seen)}`, { cause: error })
  }
  const posted = await page.evaluate(
    ({ method, items }) => {
      const stream = globalThis.__quirkyRenderCheckSubscribes.find(
        (entry) => entry.method === method
      )
      const frames = [
        ...items.map((item, index) => ({ type: 'item', item, cursor: `c${index + 1}` })),
        { type: 'ready', cursor: `c${items.length + 1}` }
      ]
      return frames.map((frame) => globalThis.__quirkyRenderCheckEmitEvent(stream.id, frame))
    },
    { method: LEDGER, items: ITEMS }
  )
  expect(posted.every((result) => result === 'posted')).toBe(true)
}

function row(page, title) {
  return page.getByTestId('needs-you-row').filter({ hasText: title })
}

async function openedHrefs(page) {
  return page.evaluate(() => globalThis.__quirkyOpenedHrefs)
}

describeRender('phone Avatar opens an item on its source host', () => {
  it('opens only an item this host holds, and says so when it cannot', async () => {
    const { page, errors } = await openPage()
    try {
      await publishLedger(page)
      for (const item of ITEMS) {
        await row(page, item.title).waitFor()
      }

      const decision = row(page, 'Decision held on this host')
      await decision.getByRole('button', { name: 'More actions' }).click()
      await decision.getByText('Go to source', { exact: true }).click()
      expect(await openedHrefs(page)).toEqual(['/h/fixture-avatar/workstream/ws-one'])

      const watcher = row(page, 'Watcher held on this host')
      await watcher.getByRole('button', { name: 'More actions' }).click()
      await watcher.getByText(`Open on ${HOST.name}`, { exact: true }).click()
      expect(await openedHrefs(page)).toEqual([
        '/h/fixture-avatar/workstream/ws-one',
        '/needs-you?hostId=fixture-avatar&itemId=itm-this-host-watcher'
      ])
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, 'avatar-source-open-routes.png') })
      }

      for (const title of [
        'Decision held by another owner',
        'Watcher held by another owner',
        'Legacy decision without a workstream'
      ]) {
        const refused = row(page, title)
        await refused.getByText(HINT, { exact: true }).waitFor()
        expect(await refused.getByRole('button', { name: 'More actions' }).count()).toBe(0)
        expect(await refused.getByText(/Go to source|^Open on /).count()).toBe(0)
      }
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, 'avatar-source-open-refused.png') })
      }

      expect(await openedHrefs(page)).toHaveLength(2)
      const { faults, writes } = await page.evaluate(() => ({
        faults: globalThis.__quirkyRenderCheckFaults,
        writes: globalThis.__quirkyRenderCheckRequests.filter(({ method }) =>
          /^(agentSession\.(send|conversationCommand)|avatar\.(answer|reopen)|needsYou\.(answer|cancel|clear))$/.test(
            method
          )
        )
      }))
      expect(faults).toEqual([])
      expect(writes).toEqual([])
      expect(errors).toEqual([])
    } finally {
      await page.close()
    }
  }, 60_000)
})
