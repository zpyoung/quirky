import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BRIDGE_RPC_ENVELOPE_GRANT } from '../../mobile/src/mobile-web-shell/bridge/bridge-frame-fields'
import {
  WORKSTREAM_MOBILE_MANAGEMENT_CAPABILITY,
  WORKSTREAMS_RUNTIME_CAPABILITY
} from '../../src/shared/fork-workstreams/capability'
import { WORKSTREAM_LIAISON_RUNTIME_CAPABILITY } from '../../src/shared/fork-workstreams/liaison-capability'
import { RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY } from '../../src/shared/host-runtime-capabilities'
import { RUNTIME_PROTOCOL_VERSION } from '../../src/shared/protocol-version'
import { buildMobileWebAppBundle } from './build-mobile-web-app-bundle.mjs'
import { mobileWebAppDependenciesPresent } from './mobile-web-app-bundle-dependencies.mjs'
import {
  createBundleServer,
  installShellDouble,
  projectDir,
  readBridgeFaultGrant,
  readBridgeProtocolVersion,
  readShellCsp
} from './mobile-web-app-render-harness.mjs'

const route = '/h/[hostId]/workstream/[workstreamId]'
const proofDir = process.env.QUIRKY_MOBILE_WORKSTREAM_SETTINGS_PROOF_DIR
const render = mobileWebAppDependenciesPresent() ? describe : describe.skip
const at = '2026-12-11T00:00:00.000Z'
const home = {
  hostId: 'local',
  workspaceKey: 'folder:fixture-home',
  folderPath: '/tmp/fixture-home'
}
const oldRule = {
  id: 'rule-old',
  text: 'Keep patches small',
  createdBy: 'user',
  fromDecisionId: null,
  createdAt: at,
  removedAt: null
}
const newRule = { ...oldRule, id: 'rule-new', text: 'Run the affected checks' }
const session = {
  agent: 'claude',
  model: null,
  agentSessionId: null,
  providerSessionId: null,
  state: 'stopped',
  restarts: []
}
const workstream = {
  id: 'ws_fixture',
  schemaVersion: 1,
  name: 'Checkout tax',
  slug: 'checkout-tax',
  ownerHostId: 'local',
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  tracker: null,
  branchBase: 'checkout-tax',
  settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true },
  home,
  orchestrator: session,
  runId: 'run-fixture',
  members: [],
  todos: [],
  activity: [],
  rules: [oldRule]
}
const saved = {
  ...workstream,
  settings: { ...workstream.settings, liaisonEnabled: false, autoApproveWorkerStarts: true },
  rules: [{ ...oldRule, removedAt: at }, newRule]
}
const listed = {
  id: workstream.id,
  name: workstream.name,
  home,
  tracker: null,
  archivedAt: null,
  orchestrator: { agentSessionId: null, state: 'stopped' },
  liveWorkerCount: 0,
  rollup: { needsYou: 0, working: 0, done: 0 }
}
const legacyCaps = [WORKSTREAMS_RUNTIME_CAPABILITY, WORKSTREAM_LIAISON_RUNTIME_CAPABILITY]

render('packaged phone Workstream settings', () => {
  let scratch
  let browser
  let served
  let version
  let faultGrant

  beforeAll(async () => {
    version = await readBridgeProtocolVersion()
    faultGrant = await readBridgeFaultGrant()
    let outDir = join(projectDir, 'out', 'mobile-web')
    if (proofDir) {
      await mkdir(proofDir, { recursive: true })
    } else {
      scratch = await mkdtemp(join(tmpdir(), 'quirky-phone-workstream-settings-'))
      outDir = (await buildMobileWebAppBundle({ outDir: join(scratch, 'bundle') })).outDir
    }
    served = await createBundleServer({ outDir, cspHeader: await readShellCsp() })
    const executablePath = process.env.QUIRKY_MOBILE_WEB_RENDER_BROWSER
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {})
    })
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    served?.server.close()
    if (scratch) {
      await rm(scratch, { recursive: true, force: true })
    }
  })

  async function open(hostId, sourceId, legacy = false) {
    const runtimeId = `${hostId}-runtime`
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    const unexpected = []
    page.on('pageerror', (error) => unexpected.push(error.message))
    await page.route('**/*', (request) => {
      const url = request.request().url()
      if (new URL(url).origin === served.origin) {
        return request.continue()
      }
      unexpected.push(url)
      return request.abort()
    })
    await page.routeWebSocket('**/*', async (socket) => {
      unexpected.push(socket.url())
      await socket.close()
    })
    const before = { workstream, liveWorkerCount: 0 }
    const after = { workstream: saved, liveWorkerCount: 0 }
    await page.addInitScript(installShellDouble, {
      version,
      sessionId: hostId,
      buildId: 'fixture-workstream',
      route: { pathname: `/h/${hostId}/workstream/${workstream.id}` },
      host: { id: hostId, name: hostId, endpoint: 'ws://127.0.0.1:1', lastConnected: 1 },
      storage: {},
      faultGrant,
      // Fixture-only route selection; production keeps its existing native route policy.
      grants: [
        faultGrant,
        BRIDGE_RPC_ENVELOPE_GRANT,
        'navigate',
        'storage',
        'externalLink',
        'haptics'
      ],
      pageRoutes: [route],
      recordRequestOptions: true,
      replyMeta: { runtimeId },
      replySequences: { 'workstream.get': [before, before, after] },
      replies: {
        'status.get': {
          protocolVersion: RUNTIME_PROTOCOL_VERSION,
          deviceScope: 'mobile',
          capabilities: legacy
            ? legacyCaps
            : [
                ...legacyCaps,
                WORKSTREAM_MOBILE_MANAGEMENT_CAPABILITY,
                RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY
              ],
          hostDescriptor: { installationId: sourceId }
        },
        'workstream.list': { workstreams: [listed] },
        'workstream.get': after,
        'workstream.ruleAdd': { rule: newRule },
        'workstream.ruleRemove': null,
        'workstream.setLiaisonEnabled': { workstream: saved },
        'workstream.updateSettings': { workstream: saved }
      }
    })
    try {
      await page.goto(served.origin)
      await page.getByText(workstream.name, { exact: true }).waitFor({ timeout: 10_000 })
    } catch (error) {
      const faults = await page.evaluate(() => globalThis.__quirkyRenderCheckFaults)
      throw new Error(
        `Workstream route did not mount: ${JSON.stringify({ faults, unexpected, text: await page.locator('body').innerText() })}`,
        { cause: error }
      )
    }
    return { page, unexpected, expectedRuntimeSource: { sourceId, runtimeId } }
  }

  async function capture(page, name) {
    if (proofDir) {
      await page.screenshot({ path: join(proofDir, name) })
    }
  }

  async function writes(page) {
    const frames = await page.evaluate(() => globalThis.__quirkyRenderCheckRequests)
    return frames.filter(({ method }) => /^workstream\.(rule|update|set|close)/.test(method))
  }

  it('stages all controls, saves only on the current owner, and renders retired and legacy owners without writes', async () => {
    const studio = await open('studio-fixture', '11111111-1111-4111-8111-111111111111')
    const travel = await open('travel-fixture', '22222222-2222-4222-8222-222222222222')
    const legacy = await open('legacy-fixture', '33333333-3333-4333-8333-333333333333', true)
    try {
      for (const { page } of [studio, travel]) {
        await page.getByRole('button', { name: 'Workstream settings' }).click()
        await page.getByText(oldRule.text, { exact: true }).waitFor()
      }
      const { page } = studio
      const save = page.getByRole('button', { name: 'Save changes' })
      expect(await save.isDisabled()).toBe(true)
      await page.getByRole('switch', { name: 'Workstream liaison' }).click()
      await page.getByRole('switch', { name: 'Start workers without asking' }).click()
      await page.getByRole('textbox', { name: 'New standing rule' }).fill(newRule.text)
      await page.getByRole('button', { name: `Remove rule: ${oldRule.text}` }).click()
      expect(await page.getByRole('button', { name: /close workstream/i }).count()).toBe(0)
      expect(await writes(page)).toEqual([])
      await capture(page, 'phone-workstream-staged.png')
      await save.click()
      await page.getByText(newRule.text, { exact: true }).waitFor()
      const envelope = { expectedRuntimeSource: studio.expectedRuntimeSource }
      const options = { failWhenDisconnected: true }
      expect(await writes(page)).toEqual([
        {
          method: 'workstream.ruleAdd',
          params: { id: workstream.id, text: newRule.text },
          envelope,
          options
        },
        {
          method: 'workstream.ruleRemove',
          params: { id: workstream.id, ruleId: oldRule.id },
          envelope,
          options
        },
        {
          method: 'workstream.setLiaisonEnabled',
          params: { id: workstream.id, enabled: false },
          envelope,
          options
        },
        {
          method: 'workstream.updateSettings',
          params: { id: workstream.id, autoApproveWorkerStarts: true },
          envelope,
          options
        }
      ])
      expect(await save.isDisabled()).toBe(true)
      expect(await page.getByText(oldRule.text, { exact: true }).count()).toBe(0)
      await capture(page, 'phone-workstream-saved.png')

      await travel.page.getByRole('switch', { name: 'Start workers without asking' }).click()
      await travel.page.evaluate((v) => {
        globalThis.quirkyBridge.onmessage({
          data: JSON.stringify({
            v,
            type: 'state',
            connection: {
              state: 'connected',
              generation: 1,
              reconnectAttempt: 0,
              lastConnectedAt: 2,
              lastInboundAt: 2
            }
          })
        })
      }, version)
      await travel.page.getByText(/Connection changed\. Go back/).waitFor()
      expect(await travel.page.getByRole('button', { name: 'Save changes' }).count()).toBe(0)
      await capture(travel.page, 'phone-workstream-retired.png')
      expect(await legacy.page.getByRole('button', { name: 'Workstream settings' }).count()).toBe(0)
      await capture(legacy.page, 'phone-workstream-legacy.png')
      expect(await writes(travel.page)).toEqual([])
      expect(await writes(legacy.page)).toEqual([])
      for (const view of [studio, travel, legacy]) {
        expect(await view.page.evaluate(() => globalThis.__quirkyRenderCheckFaults)).toEqual([])
        expect(view.unexpected).toEqual([])
      }
    } finally {
      await Promise.all([studio.page.close(), travel.page.close(), legacy.page.close()])
    }
  }, 30_000)
})
