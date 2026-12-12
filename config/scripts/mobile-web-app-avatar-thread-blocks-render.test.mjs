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

const ROUTE = `/${MOBILE_WEB_APP_ROUTE_ROOT}/avatar-thread-blocks-probe`
const HOST = {
  id: 'fixture-avatar',
  name: 'Fixture Avatar',
  endpoint: 'ws://fixture',
  lastConnected: 1
}
const THREAD = { sessionId: 'avatar-session', tabId: 'avatar-tab', worktreeId: 'folder:home' }
const TRANSCRIPT = 'agentSession.subscribe'
const executablePath = process.env.QUIRKY_MOBILE_WEB_RENDER_BROWSER
const screenshotDir = process.env.QUIRKY_AVATAR_THREAD_SCREENSHOTS
const renderAvailable = Boolean(executablePath) || mobileWebAppDependenciesPresent()
const describeRender = renderAvailable ? describe : describe.skip

const DAY = 86_400_000
const FIRST_DAY = Date.UTC(2026, 11, 1, 12, 0, 0)
const SECOND_DAY = FIRST_DAY + 2 * DAY
const TARGET = { kind: 'workstream', id: 'ws-sync', hostId: 'local', repoId: null }

const LOG = [
  {
    seq: 1,
    id: 'log_relay',
    at: FIRST_DAY + 10_000,
    kind: 'passed',
    target: TARGET,
    body: { batchId: 'batch_one', itemIds: ['itm_one'] }
  },
  {
    seq: 2,
    id: 'log_action',
    at: FIRST_DAY + 30_000,
    kind: 'action',
    target: TARGET,
    body: { verb: 'workstream_note' }
  },
  {
    seq: 3,
    id: 'log_settled',
    at: SECOND_DAY - 3_600_000,
    kind: 'settled-for-you',
    target: null,
    body: {
      itemId: 'itm_lint',
      title: 'Lint failure',
      ruleId: 'arule_one',
      actions: ['Dismissed']
    }
  }
]

const RULES = [
  {
    id: 'arule_one',
    text: 'Dismiss lint noise',
    kind: 'judgment',
    action: null,
    scope: { kind: 'global', id: null },
    coversKinds: ['failed'],
    state: 'active',
    createdBy: 'user',
    createdAt: FIRST_DAY - 5_000,
    confirmedAt: FIRST_DAY - 1_000,
    removedAt: null
  },
  {
    id: 'arule_two',
    text: 'Settle checks that pass',
    kind: 'judgment',
    action: null,
    scope: { kind: 'global', id: null },
    coversKinds: ['finished'],
    state: 'proposed',
    createdBy: 'avatar',
    createdAt: SECOND_DAY - 7_200_000,
    confirmedAt: null,
    removedAt: null
  }
]

const CHECK = {
  id: 'chk_one',
  sessionId: THREAD.sessionId,
  turnId: 'turn-a',
  verb: 'pr_status',
  target: TARGET,
  facts: { label: 'PR 418', state: 'red' },
  at: FIRST_DAY + 20_000
}

const cursor = { epoch: 'avatar-epoch', sequence: 6 }

function message(itemId, sequence, observedAt, role, text) {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt,
    body: { kind: 'message', role, blocks: [{ type: 'text', text }] }
  }
}

function turn(itemId, sequence, observedAt, turnId, userItemId) {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt,
    body: { kind: 'turn', turnId, state: 'completed', userItemId, startedAt: observedAt }
  }
}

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
      message('u1', 1, FIRST_DAY, 'user', 'What is blocked?'),
      turn('t1', 2, FIRST_DAY, 'turn-a', 'u1'),
      message(
        'a1',
        3,
        FIRST_DAY + 60_000,
        'assistant',
        'PR 418 is red [[checked:chk_one]] and ws-sync was passed to you [[relayed:log_relay]].'
      ),
      message('u2', 4, SECOND_DAY, 'user', 'Anything else?'),
      turn('t2', 5, SECOND_DAY, 'turn-b', 'u2'),
      message(
        'a2',
        6,
        SECOND_DAY + 60_000,
        'assistant',
        'Only a stale claim remains [[checked:chk_one]] for now.'
      )
    ],
    removedItemIds: [],
    submissions: [],
    window: { oldest: { ...cursor, sequence: 1 }, newest: cursor, nextCursor: cursor },
    liveCursor: cursor,
    hasOlder: false,
    hasNewer: false
  }
}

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
  scratch = await mkdtemp(join(tmpdir(), 'quirky-mobile-avatar-thread-blocks-'))
  const appDir = join(scratch, 'app')
  const routes = join(appDir, MOBILE_WEB_APP_ROUTE_ROOT)
  const mobileSrc = join(projectDir, 'mobile', 'src')
  await mkdir(routes, { recursive: true })
  await writeFile(join(routes, '_layout.tsx'), LAYOUT_SOURCE)
  await writeFile(
    join(routes, 'avatar-thread-blocks-probe.tsx'),
    `
import { AvatarScreen } from ${JSON.stringify(join(mobileSrc, 'avatar/AvatarScreen'))}
import { useHostClient } from ${JSON.stringify(join(mobileSrc, 'transport/host-client-hooks'))}

const hostId = ${JSON.stringify(HOST.id)}
const pairedHostIds = [hostId]
const hostCapabilities = []
const ignoreNavigation = () => {}

export default function AvatarThreadBlocksProbe() {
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
    sessionId: 'avatar-thread-blocks-render-session',
    buildId: 'avatar-thread-blocks-render-fixture',
    host: HOST,
    storage: {},
    route: { pathname: ROUTE, params: {} },
    pageRoutes: [ROUTE],
    replies: {
      'avatar.state': ownerState(),
      'avatar.thread': THREAD,
      'avatar.log': { entries: LOG },
      'avatar.rules': { rules: RULES },
      'avatar.checkGet': { check: CHECK },
      'agentSession.hold': {}
    },
    streams: [TRANSCRIPT]
  })
  await page.goto(`${served.origin}/`, { waitUntil: 'domcontentloaded' })
  return { page, errors }
}

async function connect(page) {
  await page.waitForFunction(() =>
    globalThis.__quirkyRenderCheckRequests.some(({ method }) => method === 'avatar.thread')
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
}

async function showTranscript(page) {
  await page.waitForFunction(
    (method) => globalThis.__quirkyRenderCheckSubscribes.some((entry) => entry.method === method),
    TRANSCRIPT
  )
  const emitted = await page.evaluate(
    ({ method, frame }) => {
      const stream = globalThis.__quirkyRenderCheckSubscribes.find(
        (entry) => entry.method === method
      )
      return globalThis.__quirkyRenderCheckEmitEvent(stream.id, frame)
    },
    { method: TRANSCRIPT, frame: snapshot }
  )
  expect(emitted).toBe('posted')
  await page.getByText('Anything else?', { exact: true }).waitFor()
}

describeRender('phone Avatar thread blocks in a real browser', () => {
  it('draws the day recap, action, settled and rule rows between the admitted thread rows', async () => {
    const { page, errors } = await openPage()
    try {
      await connect(page)
      await showTranscript(page)

      const days = page.getByTestId('avatar-day')
      await days.first().waitFor()
      expect(await days.count()).toBe(2)
      await days.getByText('Nothing new in the log', { exact: true }).waitFor()
      await days.getByText('The log records 1 item settled for you.', { exact: true }).waitFor()

      const action = page.getByTestId('avatar-action')
      await action.getByText('Ran workstream_note', { exact: true }).waitFor()
      await action.getByText('workstream ws-sync', { exact: true }).waitFor()

      const settled = page.getByTestId('avatar-settled')
      await settled.getByText('Settled for you · Lint failure', { exact: true }).waitFor()
      await settled.getByText('Under “Dismiss lint noise”', { exact: true }).waitFor()
      await settled.getByText('Dismissed', { exact: true }).waitFor()
      expect(await settled.getByRole('button', { name: 'Reopen' }).count()).toBe(1)

      const rules = page.getByTestId('avatar-timeline-rule')
      await rules.getByText('Confirmed rule', { exact: true }).waitFor()
      await rules.getByText('Suggested rule', { exact: true }).waitFor()
      expect(await rules.getByRole('button', { name: 'Review rules' }).count()).toBe(1)
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, 'avatar-thread-blocks.png') })
      }

      const { faults, writes, methods } = await page.evaluate(() => ({
        faults: globalThis.__quirkyRenderCheckFaults,
        writes: globalThis.__quirkyRenderCheckRequests.filter(({ method }) =>
          /^(agentSession\.(send|conversationCommand)|avatar\.(answer|reopen|ruleConfirm|ruleRemove))$/.test(
            method
          )
        ),
        methods: [
          ...new Set(globalThis.__quirkyRenderCheckRequests.map(({ method }) => method))
        ].sort()
      }))
      expect(methods).toEqual(
        expect.arrayContaining(['avatar.log', 'avatar.rules', 'avatar.state', 'avatar.thread'])
      )
      expect(faults).toEqual([])
      expect(writes).toEqual([])
      expect(errors).toEqual([])
    } finally {
      await page.close()
    }
  }, 60_000)

  it('draws a relayed chip and a checked chip only for the reply whose turn recorded the check', async () => {
    const { page, errors } = await openPage()
    try {
      await connect(page)
      await showTranscript(page)

      const relayed = page.getByTestId('avatar-claim-relayed')
      await relayed.first().waitFor()
      expect(await relayed.count()).toBe(1)
      expect(await relayed.first().innerText()).toContain('per ws-sync')

      const checked = page.getByTestId('avatar-claim-checked')
      await checked.first().waitFor()
      expect(await checked.count()).toBe(1)
      expect(await checked.first().innerText()).toContain('✓ PR 418 · red · checked')

      await page.getByText('Only a stale claim remains', { exact: false }).waitFor()
      expect(await page.getByText('[[', { exact: false }).count()).toBe(0)
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, 'avatar-thread-claims.png') })
      }
      expect(errors).toEqual([])
    } finally {
      await page.close()
    }
  }, 60_000)
})
