import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY } from '../../src/shared/account-runtime-capabilities'
import { CLAUDE_SYSTEM_DEFAULT_USAGE_ACCOUNT_ID } from '../../src/shared/rate-limit-types'
import { buildMobileWebAppBundle } from './build-mobile-web-app-bundle.mjs'
import { mobileWebAppDependenciesPresent } from './mobile-web-app-bundle-dependencies.mjs'
import { MOBILE_WEB_PAGE_ROUTES } from './mobile-web-page-routes.mjs'
import {
  createBundleServer,
  installShellDouble,
  projectDir,
  readBridgeFaultGrant,
  readBridgeProtocolVersion,
  readShellCsp
} from './mobile-web-app-render-harness.mjs'

const route = '/h/[hostId]/accounts'
const proofDir = process.env.QUIRKY_MOBILE_ACCOUNTS_PROOF_DIR
const render = mobileWebAppDependenciesPresent() ? describe : describe.skip

function windowUsage(usedPercent, windowMinutes) {
  return { usedPercent, windowMinutes, resetsAt: null, resetDescription: null }
}

function antigravityOwner(label, bucket, usedPercent) {
  return {
    accounts: [
      {
        id: `${label}-account`,
        email: `${label}@example.invalid`,
        displayName: label,
        usage: {
          updatedAt: 1_700_000_000_000,
          buckets: [
            {
              name: bucket,
              usedPercent,
              windowMinutes: 10080,
              resetsAt: null,
              resetDescription: null
            }
          ]
        }
      }
    ],
    activeAccountId: null,
    selectedAccountId: `${label}-account`
  }
}

function snapshot(active, system, status = 'ok') {
  return {
    claude: {
      accounts: [{ id: 'saved', displayName: 'Saved Claude', email: 'fixture@example.invalid' }],
      activeAccountId: 'saved'
    },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude: {
        provider: 'claude',
        session: windowUsage(active, 300),
        weekly: null,
        updatedAt: 100,
        error: null,
        status: 'ok'
      },
      codex: null,
      inactiveClaudeAccounts:
        system === undefined
          ? []
          : [
              {
                accountId: CLAUDE_SYSTEM_DEFAULT_USAGE_ACCOUNT_ID,
                rateLimits: {
                  provider: 'claude',
                  session: system === null ? null : windowUsage(system[0], 300),
                  weekly: system === null ? null : windowUsage(system[1], 10080),
                  updatedAt: 100,
                  status,
                  error: null
                },
                updatedAt: 100,
                isFetching: false
              }
            ],
      inactiveCodexAccounts: []
    }
  }
}

render('packaged phone Accounts usage', () => {
  let scratch
  let server
  let browser
  let origin
  let version
  let faultGrant

  beforeAll(async () => {
    const cspHeader = await readShellCsp()
    version = await readBridgeProtocolVersion()
    faultGrant = await readBridgeFaultGrant()
    if (proofDir) {
      await mkdir(proofDir, { recursive: true })
    } else {
      scratch = await mkdtemp(join(tmpdir(), 'quirky-phone-accounts-'))
    }
    const outDir = proofDir
      ? join(projectDir, 'out', 'mobile-web')
      : (await buildMobileWebAppBundle({ outDir: join(scratch, 'bundle') })).outDir
    const served = await createBundleServer({ outDir, cspHeader })
    server = served.server
    origin = served.origin
    const executablePath = process.env.QUIRKY_MOBILE_WEB_RENDER_BROWSER
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {})
    })
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    server?.close()
    if (scratch) {
      await rm(scratch, { recursive: true, force: true })
    }
  })

  async function open(id, name, { capabilities = [], replies = {} } = {}) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    const blocked = []
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', (request) => {
      if (new URL(request.request().url()).origin === origin) {
        return request.continue()
      }
      blocked.push(request.request().url())
      return request.abort()
    })
    await page.routeWebSocket('**/*', async (socket) => {
      blocked.push(socket.url())
      await socket.close()
    })
    const declared = MOBILE_WEB_PAGE_ROUTES.find(({ pathname }) => pathname === route)
    await page.addInitScript(installShellDouble, {
      version,
      sessionId: id,
      buildId: 'synthetic-accounts',
      route: { pathname: `/h/${id}/accounts` },
      host: { id, name, endpoint: 'ws://127.0.0.1:1', lastConnected: 1 },
      storage: {},
      faultGrant,
      grants: [faultGrant, ...declared.grants],
      pageRoutes: ['/h/[hostId]', route],
      replies: {
        'status.get': {
          protocolVersion: 5,
          minCompatibleMobileVersion: 1,
          appVersion: '2026.1210.5',
          capabilities
        },
        ...replies
      },
      streams: ['accounts.subscribe']
    })
    await page.goto(origin)
    try {
      await page.getByText(name, { exact: true }).waitFor({ timeout: 10_000 })
    } catch (cause) {
      const observed = await page.evaluate(() => ({
        text: document.body.innerText,
        faults: globalThis.__quirkyRenderCheckFaults
      }))
      throw new Error(
        `Accounts did not open for ${name}: ${JSON.stringify({ observed, errors, blocked })}`,
        {
          cause
        }
      )
    }
    return {
      page,
      blocked,
      errors,
      systemRow: page.getByText('System default', { exact: true }).first().locator('xpath=../..'),
      savedRow: page.getByText('Saved Claude', { exact: true }).locator('xpath=../..')
    }
  }

  async function streamId(page, previous) {
    const handle = await page.waitForFunction((old) => {
      const streams = globalThis.__quirkyRenderCheckSubscribes
      return streams?.findLast(({ id, method }) => method === 'accounts.subscribe' && id !== old)
        ?.id
    }, previous)
    const id = await handle.jsonValue()
    await handle.dispose()
    return id
  }

  function emit(page, id, event) {
    return page.evaluate(
      ({ stream, payload }) => globalThis.__quirkyRenderCheckEmitEvent(stream, payload),
      { stream: id, payload: event }
    )
  }

  async function show({ page, savedRow, systemRow }, stream, data, saved, system) {
    expect(await emit(page, stream, { type: 'snapshot', snapshot: data })).toBe('posted')
    await savedRow.getByText(`${saved}%`, { exact: true }).waitFor()
    if (system === null) {
      await expect.poll(() => systemRow.getByText('—', { exact: true }).count()).toBe(2)
    } else {
      for (const score of system) {
        await systemRow.getByText(`${score}%`, { exact: true }).waitFor()
        expect(await savedRow.getByText(`${score}%`, { exact: true }).count()).toBe(0)
      }
    }
    expect(await systemRow.getByText(`${saved}%`, { exact: true }).count()).toBe(0)
  }

  function connection(page, state, generation) {
    return page.evaluate(
      ({ v, state, generation }) => {
        globalThis.quirkyBridge.onmessage({
          data: JSON.stringify({
            v,
            type: 'state',
            connection: {
              state,
              generation,
              reconnectAttempt: 0,
              lastConnectedAt: generation + 1,
              lastInboundAt: generation + 1
            }
          })
        })
      },
      { v: version, state, generation }
    )
  }

  async function capture(page, file) {
    if (proofDir) {
      await page.screenshot({ path: join(proofDir, file) })
    }
  }

  async function assertReadOnly({ page, blocked, errors }, reads = []) {
    const methods = await page.evaluate(() =>
      globalThis.__quirkyRenderCheckRequests.map(({ method }) => method)
    )
    expect(methods.filter((method) => method !== 'status.get' && !reads.includes(method))).toEqual(
      []
    )
    expect(await page.evaluate(() => globalThis.__quirkyRenderCheckFaults)).toEqual([])
    expect(blocked).toEqual([])
    expect(errors).toEqual([])
  }

  it('shows independent meters per owner and leaves old, empty and refused quota unavailable', async () => {
    const studio = await open('studio-fixture', 'Studio fixture')
    const travel = await open('travel-fixture', 'Travel fixture')
    try {
      const studioStream = await streamId(studio.page)
      const travelStream = await streamId(travel.page)
      await show(studio, studioStream, snapshot(21, [0, 14]), 21, [0, 14])
      await show(travel, travelStream, snapshot(54, [37, 72]), 54, [37, 72])
      expect(await studio.systemRow.getByText('37%', { exact: true }).count()).toBe(0)
      expect(await travel.systemRow.getByText('14%', { exact: true }).count()).toBe(0)
      await capture(studio.page, 'phone-claude-studio.png')
      await capture(travel.page, 'phone-claude-travel.png')

      await connection(studio.page, 'auth-failed', 1)
      await studio.systemRow.waitFor({ state: 'detached' })
      await connection(studio.page, 'connected', 2)
      const reconnected = await streamId(studio.page, studioStream)
      expect(
        await emit(studio.page, studioStream, {
          type: 'snapshot',
          snapshot: snapshot(99, [98, 97])
        })
      ).toBe('no-stream')
      await show(studio, reconnected, snapshot(22), 22, null)
      expect(await studio.page.getByText(/^(0|14|97|98|99)%$/).count()).toBe(0)
      await capture(studio.page, 'phone-claude-older.png')
      await show(studio, reconnected, snapshot(23, null), 23, null)
      await show(studio, reconnected, snapshot(24, null, 'unavailable'), 24, null)
      await capture(studio.page, 'phone-claude-unavailable.png')
      await assertReadOnly(studio)
      await assertReadOnly(travel)
    } finally {
      await Promise.all([studio.page.close(), travel.page.close()])
    }
  })

  it('shows each owner’s saved Antigravity meters and never fills an old, refused or stale owner', async () => {
    const capable = { capabilities: [ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY] }
    const list = 'accounts.antigravityList'
    const studio = await open('studio-agy', 'Studio agy', {
      ...capable,
      replies: { [list]: antigravityOwner('Studio', 'Pro models', 40) }
    })
    const travel = await open('travel-agy', 'Travel agy', {
      ...capable,
      replies: { [list]: antigravityOwner('Travel', 'Flash', 12) }
    })
    const older = await open('older-agy', 'Older agy')
    const refused = await open('refused-agy', 'Refused agy', capable)
    const title = (page) => page.getByText('Antigravity', { exact: true })
    const requested = (page, method) =>
      page.evaluate(
        (name) => globalThis.__quirkyRenderCheckRequests.filter((r) => r.method === name).length,
        method
      )
    try {
      const streams = await Promise.all(
        [studio, travel, older, refused].map((c) => streamId(c.page))
      )
      await Promise.all(
        [studio, travel, older, refused].map((c, i) =>
          show(c, streams[i], snapshot(21, [0, 14]), 21, [0, 14])
        )
      )
      await studio.page.getByText('Pro models: 40% used').waitFor()
      await travel.page.getByText('Flash: 12% used').waitFor()
      expect(await studio.page.getByText(/Flash/).count()).toBe(0)
      expect(await travel.page.getByText(/Pro models/).count()).toBe(0)
      await capture(studio.page, 'phone-antigravity-studio.png')
      await capture(travel.page, 'phone-antigravity-travel.png')

      await expect.poll(() => requested(refused.page, list)).toBe(1)
      await expect.poll(() => requested(older.page, 'status.get')).toBeGreaterThan(0)
      await older.page.waitForTimeout(500)
      for (const owner of [older, refused]) {
        expect(await title(owner.page).count()).toBe(0)
        expect(await owner.page.getByText(/Pro models|Flash/).count()).toBe(0)
      }
      expect(await requested(older.page, list)).toBe(0)
      await capture(older.page, 'phone-antigravity-older.png')

      await connection(studio.page, 'auth-failed', 1)
      await studio.page.getByText(/Pro models/).waitFor({ state: 'detached' })
      expect(await title(studio.page).count()).toBe(0)
      await connection(studio.page, 'connected', 2)
      const reconnected = await streamId(studio.page, streams[0])
      await show(studio, reconnected, snapshot(22), 22, null)
      await studio.page.getByText('Pro models: 40% used').waitFor()
      expect(await requested(studio.page, list)).toBeGreaterThan(1)

      await assertReadOnly(studio, [list])
      await assertReadOnly(travel, [list])
      await assertReadOnly(older)
      await assertReadOnly(refused, [list])
    } finally {
      await Promise.all([studio, travel, older, refused].map((owner) => owner.page.close()))
    }
  })
})
