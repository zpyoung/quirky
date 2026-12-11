import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chromium } from 'playwright-core'
import { IssueStore } from '../../src/main/issues/issue-store'
import {
  agentActor,
  fixtureFolder,
  fixtureGroup,
  HUMAN
} from '../../src/main/issues/issues-fixtures'
import { IssuesService } from '../../src/main/issues/issues-service'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../src/shared/mobile-desktop-relay-contract'
import { MOBILE_ISSUES_RUNTIME_CAPABILITY } from '../../src/shared/mobile-runtime-capabilities'
import {
  DESKTOP_PROTOCOL_VERSION,
  MIN_COMPATIBLE_MOBILE_VERSION
} from '../../src/shared/protocol-version'
import {
  IssueCreateInputSchema,
  IssueListQuerySchema,
  IssueRefSchema,
  IssueTriageQuerySchema,
  IssueTriageSeenInputSchema,
  IssueUpdateInputSchema
} from '../../src/shared/rpc-contract/issues-params'
import { BRIDGE_RPC_ENVELOPE_GRANT } from '../../mobile/src/mobile-web-shell/bridge/bridge-frame-fields'
import { buildMobileWebAppBundle } from './build-mobile-web-app-bundle.mjs'
import { mobileWebAppDependenciesPresent } from './mobile-web-app-bundle-dependencies.mjs'
import {
  createBundleServer,
  installShellDouble,
  readBridgeFaultGrant,
  readBridgeProtocolVersion,
  readShellCsp
} from './mobile-web-app-render-harness.mjs'

/**
 * The tasks page route in a real browser: its own file, as C1.10 split the harness for.
 *
 * What only a browser answers for this route: that every module in its closure evaluates under
 * React Native Web, that the provider param the shell names reaches the screen, and that its chunk
 * arrives over the wire.
 *
 * It does not cover the three seams this series added. The closing note below says why, and where
 * each is proved instead.
 */

const HOST_ROUTE = '/h/render-check-host'
const TASKS_ROUTE = `${HOST_ROUTE}/tasks`
/** The patterns `init.pageRoutes` names, which is what the page matches a navigation against. */
const PAGE_ROUTE_PATTERNS = ['/h/[hostId]', '/h/[hostId]/tasks']
const SHELL_SESSION_ID = 'render-check-session'
const SHELL_BUILD_ID = 'render-check-build'
const SHELL_HOST = {
  id: 'render-check-host',
  name: 'Render Check Host',
  endpoint: 'ws://render-check',
  lastConnected: 1
}
const UNMATCHED = 'Unmatched Route'
const ROUTE_KEY = './h/[hostId]/tasks.tsx'
/** Exactly what the route declares in `MOBILE_WEB_PAGE_ROUTES`, plus the protocol's own grant. */
const TASKS_GRANTS = ['navigate', 'storage', 'externalLink', 'haptics', 'native.clipboard.write']
const OWNER_B = 'runtime:scratch-b'
const LEGACY = 'runtime:scratch-legacy'
const TARGET = { project: 'folder:f-notes' }
const REPLY_BINDING = '__quirkyResolveTasksFixtureRpc'

const bundles = mobileWebAppDependenciesPresent()
const describeRender = bundles ? describe : describe.skip

let scratch
let server
let browser
let origin
let routeChunks = {}
let cspHeader = null
let bridgeVersion = null
let faultGrant = null

beforeAll(async () => {
  if (!bundles) {
    return
  }
  cspHeader = await readShellCsp()
  bridgeVersion = await readBridgeProtocolVersion()
  faultGrant = await readBridgeFaultGrant()
  scratch = await mkdtemp(join(tmpdir(), 'quirky-mobile-web-app-tasks-'))
  const built = await buildMobileWebAppBundle({ outDir: join(scratch, 'bundle') })
  routeChunks = built.routeChunks
  const served = await createBundleServer({ outDir: built.outDir, cspHeader })
  server = served.server
  origin = served.origin
  const executablePath = process.env.QUIRKY_MOBILE_WEB_RENDER_BROWSER
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
}, 180_000)

afterAll(async () => {
  await browser?.close()
  server?.close()
  if (scratch) {
    await rm(scratch, { recursive: true, force: true })
  }
})

/** A page carrying every signal these cases read: uncaught errors, console errors, script paths. */
async function openPage({
  shellRoute,
  shellGrants,
  shellPageRoutes = null,
  replies,
  handleRequest,
  streams
} = {}) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  if (handleRequest) {
    await page.exposeFunction(REPLY_BINDING, handleRequest)
  }
  // At document start, where the native shell installs the real channel: the entry reads it while
  // its own script runs, so a channel added after `load` would already be too late.
  await page.addInitScript(installShellDouble, {
    version: bridgeVersion,
    sessionId: SHELL_SESSION_ID,
    buildId: SHELL_BUILD_ID,
    route: shellRoute,
    host: SHELL_HOST,
    storage: {},
    faultGrant,
    // The harness falls back to the fault grant alone, which is the ungranted page.
    grants: shellGrants ?? [faultGrant],
    pageRoutes: shellPageRoutes,
    replies,
    requestBinding: handleRequest ? REPLY_BINDING : undefined,
    streams
  })
  const errors = []
  const scripts = []
  let reportUncaught = () => {}
  const uncaught = new Promise((resolve) => {
    reportUncaught = resolve
  })
  page.on('pageerror', (error) => {
    errors.push(`${error.name}: ${error.message}`)
    reportUncaught(error)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(`console.error: ${message.text()}`)
    }
  })
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname
    if (response.status() === 200 && path.endsWith('.js')) {
      scripts.push(path)
    }
  })
  return { page, errors, scripts, uncaught }
}

/**
 * Wait for the entry to mount and then for the route's own content, polled rather than read once:
 * every screen is deferred behind `import()`, so `mounted` lands while the chunk is still arriving.
 */
async function waitForRoute({ page, errors, uncaught }, route, awaitText) {
  const named = (cause, what) =>
    new Error(`${route} ${what}: ${errors.join(' | ') || 'no page or console error'}`, { cause })
  const race = async (wait) =>
    Promise.race([
      wait.then(
        () => null,
        (error) => error
      ),
      uncaught
    ])
  const cause = await race(
    page.waitForFunction(() => document.documentElement.dataset.quirkyWebEntry === 'mounted', {
      timeout: 30_000,
      polling: 250
    })
  )
  if (cause) {
    const state = await page.evaluate(
      () => document.documentElement.dataset.quirkyWebEntry ?? 'absent'
    )
    throw named(cause, `never mounted (entry ${state})`)
  }
  const paintCause = await race(
    page.waitForFunction((needle) => document.body.innerText.includes(needle), awaitText, {
      timeout: 30_000,
      polling: 250
    })
  )
  if (paintCause) {
    const rendered = await page.evaluate(() => ({
      route: location.pathname + location.search,
      text: document.body.innerText.slice(0, 300),
      faults: globalThis.__quirkyRenderCheckFaults ?? []
    }))
    throw named(
      paintCause,
      `mounted but never painted ${JSON.stringify(awaitText)} (${JSON.stringify(rendered)})`
    )
  }
  for (const fault of await page.evaluate(() => globalThis.__quirkyRenderCheckFaults ?? [])) {
    errors.push(`page fault: ${fault}`)
  }
}

/** Opens the document at `/`, the one path the shell serves, and lets the page route itself. */
async function openRoute(route, awaitText, options = {}) {
  const opened = await openPage({ shellRoute: { pathname: route }, ...options })
  await opened.page.goto(`${origin}/`, { waitUntil: 'load' })
  await waitForRoute(opened, route, awaitText)
  return opened
}

async function withOwnerTasks(run) {
  const folder = fixtureFolder('f-notes', 'Shared scratch notes', 'g-notes')
  const catalog = () => ({
    projects: [],
    groups: [fixtureGroup('g-notes', 'Scratch notes', null)],
    folders: [folder],
    worktrees: [],
    repos: []
  })
  const dbA = new IssueStore({ profileDirectory: ':memory:' })
  const dbB = new IssueStore({ profileDirectory: ':memory:' })
  const a = new IssuesService({ db: dbA, catalog })
  const b = new IssuesService({ db: dbB, catalog })
  const calls = []
  let fixtureGate
  let opened
  function hold(owner, method) {
    const gate = { owner, method, ...Promise.withResolvers(), call: undefined }
    fixtureGate = gate
    return {
      async releaseAfterSwitch(page) {
        gate.resolve()
        const { id } = gate.call
        await page.waitForFunction(
          (replyId) => globalThis.__quirkyRenderCheckDelivered.has(replyId),
          id
        )
        fixtureGate = undefined
      },
      async waitUntilHeld() {
        await vi.waitFor(() => expect(gate.call).toBeDefined())
        return gate.call
      }
    }
  }
  const methods = {
    'issues.list': (service, params) => service.list(IssueListQuerySchema.parse(params)),
    'issues.triage': (service, params) => service.triage(IssueTriageQuerySchema.parse(params)),
    'issues.update': (service, params) =>
      service.update(IssueUpdateInputSchema.parse(params), HUMAN),
    'issues.create': (service, params) =>
      service.create(IssueCreateInputSchema.parse(params), HUMAN),
    'issues.get': (service, params) => service.get(IssueRefSchema.parse(params)),
    'issues.triageSeen': async (service, params) => {
      await service.markTriageSeen(IssueTriageSeenInputSchema.parse(params))
      return { ok: true }
    }
  }
  async function handleRequest({ id, method, params, envelope }) {
    const owner = envelope?.executionHost ?? 'local'
    const call = { id, method, owner, params }
    calls.push(call)
    if (method === 'status.get') {
      return {
        protocolVersion: owner === LEGACY ? DESKTOP_PROTOCOL_VERSION - 1 : DESKTOP_PROTOCOL_VERSION,
        minCompatibleMobileVersion: MIN_COMPATIBLE_MOBILE_VERSION,
        capabilities:
          owner === LEGACY
            ? ['ledger.v1']
            : owner === 'local'
              ? [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY, MOBILE_ISSUES_RUNTIME_CAPABILITY]
              : [MOBILE_ISSUES_RUNTIME_CAPABILITY]
      }
    }
    if (method === 'repo.list' && owner === 'local') {
      return {
        repos: [
          { id: 'repo-b', displayName: 'Scratch B', executionHostId: OWNER_B },
          { id: 'repo-legacy', displayName: 'Scratch Legacy', executionHostId: LEGACY }
        ]
      }
    }
    const service = owner === 'local' ? a : owner === OWNER_B ? b : null
    if (service && method === 'project.list') {
      return { projects: [] }
    }
    if (service && method === 'folderWorkspace.list') {
      return { folderWorkspaces: [folder] }
    }
    if (!service || !Object.hasOwn(methods, method)) {
      throw new Error(`Unexpected fixture RPC: ${owner} ${method}`)
    }
    const gate =
      fixtureGate?.owner === owner && fixtureGate.method === method && !fixtureGate.call
        ? fixtureGate
        : null
    const result = await methods[method](service, params)
    if (gate) {
      gate.call = call
      await gate.promise
    }
    return result
  }
  async function file(service, title) {
    const result = await service.create({ target: TARGET, kind: 'bug', title }, agentActor())
    expect(result.kind).toBe('created')
    return result.issue
  }
  try {
    const issueA = await file(a, 'Retest clipboard receipt on Scratch A')
    const issueB = await file(b, 'Review sync reminder on Scratch B')
    // The wrong owner can accept the same id, revision and folder key, so misrouting is observable.
    expect([issueA.id, issueA.revision]).toEqual([issueB.id, issueB.revision])
    opened = await openRoute(TASKS_ROUTE, issueA.title, {
      shellRoute: { pathname: TASKS_ROUTE, params: { taskSource: 'quirky-issues' } },
      shellGrants: [faultGrant, BRIDGE_RPC_ENVELOPE_GRANT, ...TASKS_GRANTS],
      shellPageRoutes: PAGE_ROUTE_PATTERNS,
      streams: ['runtime.clientEvents.subscribe'],
      handleRequest
    })
    await run({ ...opened, a, b, calls, hold, issueA, issueB })
    expect(await opened.page.evaluate(() => globalThis.__quirkyRenderCheckFaults)).toEqual([])
    expect(opened.errors).toEqual([])
  } finally {
    fixtureGate?.resolve()
    await opened?.page.close()
    dbA.close()
    dbB.close()
  }
}

async function chooseIssuesHost(page, label) {
  await page.getByRole('button', { name: 'Choose Issues host' }).click()
  const option = page.getByRole('button', { name: label })
  await option.click()
  await option.waitFor({ state: 'hidden' })
}

async function captureOwnerTasks(page, name) {
  const directory = process.env.QUIRKY_MOBILE_ISSUES_PROOF_DIR
  if (directory) {
    await mkdir(directory, { recursive: true })
    await page.screenshot({ path: join(directory, name) })
  }
}

async function readIssues(service) {
  return (await service.list({ target: TARGET })).issues.map(({ title, status }) => [title, status])
}

describeRender('the tasks route in a real browser', () => {
  /**
   * Every module in this route's closure imports and evaluates under React Native Web. How many
   * that is, and which, is pinned by `mobile-web-app-tasks-external-links.test.mjs`; repeating a
   * count here would be a second number to keep in step with the first.
   *
   * The unit tests cannot say this: they mock react-native, safe-area, svg, lucide and the icon
   * assets away, because react-native is Flow source vitest will not parse. Import-time breakage
   * in any of those modules has no other test.
   */
  it('mounts the tasks screen rather than the unmatched route', async () => {
    const opened = await openRoute(TASKS_ROUTE, 'Tasks', {
      shellGrants: [faultGrant, ...TASKS_GRANTS],
      shellPageRoutes: PAGE_ROUTE_PATTERNS
    })
    const text = await opened.page.evaluate(() => document.body.innerText)
    expect(text).toContain('Tasks')
    expect(text).not.toContain(UNMATCHED)
    expect(opened.errors).toEqual([])
    await opened.page.close()
  }, 60_000)

  it('carries the provider the shell named into the url the screen reads', async () => {
    // `taskSource` is the one page route with a query param, and it crosses in
    // `init.route.params`. Without this the param is only assumed to survive the handshake.
    const opened = await openPage({
      shellRoute: { pathname: TASKS_ROUTE, params: { taskSource: 'linear' } },
      shellGrants: [faultGrant, ...TASKS_GRANTS],
      shellPageRoutes: PAGE_ROUTE_PATTERNS
    })
    await opened.page.goto(`${origin}/`, { waitUntil: 'load' })
    await waitForRoute(opened, TASKS_ROUTE, 'Tasks')
    const url = await opened.page.evaluate(() => location.pathname + location.search)
    expect(url).toBe(`${TASKS_ROUTE}?taskSource=linear`)
    expect(opened.errors).toEqual([])
    await opened.page.close()
  }, 60_000)

  it('browses, triages, and creates Issues in a folder on the paired host', async () => {
    const existing = {
      id: 'NTS-1',
      title: 'Review folder permissions',
      description: 'Check the workspace settings.',
      status: 'triage',
      kind: 'task',
      priority: 'high',
      revision: 7
    }
    const created = { ...existing, id: 'NTS-2', title: 'Gather launch notes', status: 'backlog' }
    const opened = await openPage({
      shellRoute: { pathname: TASKS_ROUTE, params: { taskSource: 'quirky-issues' } },
      shellGrants: [faultGrant, ...TASKS_GRANTS],
      shellPageRoutes: PAGE_ROUTE_PATTERNS,
      streams: ['runtime.clientEvents.subscribe'],
      replies: {
        'status.get': {
          protocolVersion: DESKTOP_PROTOCOL_VERSION,
          minCompatibleMobileVersion: MIN_COMPATIBLE_MOBILE_VERSION,
          capabilities: ['mobile.issues.v1']
        },
        'project.list': { projects: [] },
        'folderWorkspace.list': { folderWorkspaces: [{ id: 'notes', name: 'Notes' }] },
        'issues.list': { issues: [existing] },
        'issues.triage': {
          items: [{ issue: existing, stale: false, duplicateHint: [] }],
          changedByAgents: []
        },
        'issues.update': { issue: { ...existing, status: 'todo', revision: 8 } },
        'issues.triageSeen': { ok: true },
        'issues.create': { kind: 'created', issue: created },
        'issues.get': { issue: created, activity: [] }
      }
    })
    const { page } = opened
    try {
      await page.goto(`${origin}/`, { waitUntil: 'load' })
      await waitForRoute(opened, TASKS_ROUTE, 'Quirky Issues')
      await page.getByRole('button', { name: /Review folder permissions/ }).waitFor()
      await page.getByRole('radio', { name: 'Triage' }).click()
      await page.getByRole('button', { name: 'Move to Todo' }).click()
      await page.waitForFunction(() =>
        globalThis.__quirkyRenderCheckRequests.some(
          ({ method, params }) =>
            method === 'issues.update' &&
            params.id === 'NTS-1' &&
            params.ifRevision === 7 &&
            params.status === 'todo' &&
            params.target.project === 'folder:notes'
        )
      )
      await page.getByRole('button', { name: 'New issue' }).click()
      await page.getByRole('textbox', { name: 'Issue title' }).fill('Gather launch notes')
      await page.getByRole('button', { name: 'Create issue' }).click()
      await page.getByRole('heading', { name: 'Gather launch notes' }).waitFor()
      const createRequest = await page.evaluate(() =>
        globalThis.__quirkyRenderCheckRequests.find(({ method }) => method === 'issues.create')
      )
      expect(createRequest?.params).toMatchObject({
        title: 'Gather launch notes',
        target: { project: 'folder:notes' }
      })
      expect(opened.errors).toEqual([])
    } finally {
      await page.close()
    }
  }, 60_000)

  it('discards a delayed triage read on owner switch and applies a fresh decision only to the selected owner', async () => {
    await withOwnerTasks(async ({ page, a, b, calls, hold, issueA, issueB }) => {
      const delayed = hold('local', 'issues.triage')
      await page.getByRole('radio', { name: 'Triage' }).click()
      await delayed.waitUntilHeld()

      await chooseIssuesHost(page, /^Server · Scratch B/)
      await page.getByRole('button', { name: new RegExp(issueB.title) }).waitFor()
      await page.getByRole('radio', { name: 'Triage' }).click()
      await page.getByRole('button', { name: issueB.title, exact: true }).waitFor()
      await delayed.releaseAfterSwitch(page)
      expect(await page.getByRole('button', { name: issueA.title, exact: true }).count()).toBe(0)
      expect(calls.filter(({ method }) => method === 'issues.update')).toEqual([])
      expect(await readIssues(a)).toEqual([[issueA.title, 'triage']])
      expect(await readIssues(b)).toEqual([[issueB.title, 'triage']])

      await page.getByRole('button', { name: 'Move to Todo' }).click()
      await page.getByText('Triage is clear.', { exact: true }).waitFor()
      expect(calls.filter(({ method }) => method === 'issues.update')).toMatchObject([
        { owner: OWNER_B, params: { id: issueB.id, target: TARGET, ifRevision: issueB.revision } }
      ])
      expect(await readIssues(a)).toEqual([[issueA.title, 'triage']])
      expect(await readIssues(b)).toEqual([[issueB.title, 'todo']])
      await captureOwnerTasks(page, 'mobile-issues-current-owner-triaged.png')
    })
  }, 60_000)

  it('keeps a submitted quick-create on its original owner and opens only a freshly submitted issue on the new owner', async () => {
    await withOwnerTasks(async ({ page, a, b, calls, hold, issueA, issueB }) => {
      const delayed = hold(OWNER_B, 'issues.create')
      const oldTitle = 'File a scratch clipboard follow-up'
      const newTitle = 'Check the scratch sync schedule'
      const submit = async (title) => {
        await page.getByRole('button', { name: 'New issue' }).click()
        await page.getByRole('textbox', { name: 'Issue title' }).fill(title)
        await page.getByRole('button', { name: 'Create issue' }).click()
      }

      await chooseIssuesHost(page, /^Server · Scratch B/)
      await page.getByRole('button', { name: new RegExp(issueB.title) }).waitFor()
      await submit(oldTitle)
      await delayed.waitUntilHeld()
      await chooseIssuesHost(page, 'This host')
      await page.getByRole('button', { name: new RegExp(issueA.title) }).waitFor()
      expect(await page.getByRole('textbox', { name: 'Issue title' }).count()).toBe(0)
      await delayed.releaseAfterSwitch(page)
      expect(await page.getByRole('heading', { name: oldTitle }).count()).toBe(0)
      expect(calls.filter(({ method }) => method === 'issues.get')).toEqual([])
      expect(await readIssues(a)).toEqual([[issueA.title, 'triage']])
      expect(await readIssues(b)).toEqual(
        expect.arrayContaining([
          [issueB.title, 'triage'],
          [oldTitle, 'backlog']
        ])
      )

      await submit(newTitle)
      await page.getByRole('heading', { name: newTitle }).waitFor()
      const { issues } = await a.list({ target: TARGET, text: newTitle })
      expect(issues).toMatchObject([{ title: newTitle, status: 'backlog' }])
      expect(calls.filter(({ method }) => method === 'issues.create')).toMatchObject([
        { owner: OWNER_B, params: { target: TARGET, title: oldTitle } },
        { owner: 'local', params: { target: TARGET, title: newTitle } }
      ])
      expect(calls.filter(({ method }) => method === 'issues.get')).toMatchObject([
        { owner: 'local', params: { target: TARGET, id: issues[0].id } }
      ])
      expect((await b.list({ target: TARGET, text: newTitle })).issues).toEqual([])
      expect((await a.list({ target: TARGET, text: oldTitle })).issues).toEqual([])
      await captureOwnerTasks(page, 'mobile-issues-current-owner-created.png')
    })
  }, 60_000)

  it('keeps Tasks restricted on a selected ledger-only owner without falling back', async () => {
    await withOwnerTasks(async ({ page, a, b, calls, issueA, issueB }) => {
      await page.getByRole('radio', { name: 'Triage' }).click()
      await page.getByRole('button', { name: issueA.title, exact: true }).waitFor()
      const start = calls.length
      await chooseIssuesHost(page, /^Server · Scratch Legacy/)
      await page.getByText('Update this host to use Quirky Issues on mobile.').waitFor()
      expect(await page.getByRole('radio', { name: 'Triage' }).count()).toBe(0)
      expect(await page.getByRole('button', { name: 'New issue' }).count()).toBe(0)
      expect(await page.getByRole('button', { name: issueA.title, exact: true }).count()).toBe(0)
      const switchedCalls = calls.slice(start)
      expect(
        switchedCalls.filter(({ method, owner }) => method === 'status.get' && owner === LEGACY)
      ).toHaveLength(1)
      expect(
        switchedCalls.filter(
          ({ method, owner }) =>
            /^(issues\.|ledger\.|project\.list$|folderWorkspace\.list$)/.test(method) &&
            !(method === 'issues.triageSeen' && owner === 'local')
        )
      ).toEqual([])
      expect(await page.evaluate(() => location.pathname + location.search)).toBe(
        `${TASKS_ROUTE}?taskSource=quirky-issues`
      )
      expect(await readIssues(a)).toEqual([[issueA.title, 'triage']])
      expect(await readIssues(b)).toEqual([[issueB.title, 'triage']])
      await captureOwnerTasks(page, 'mobile-issues-legacy-owner-restricted.png')
    })
  }, 60_000)

  it("fetches this route's own chunk on a client-side navigation", async () => {
    const opened = await openRoute(HOST_ROUTE, SHELL_HOST.name, {
      shellGrants: [faultGrant, ...TASKS_GRANTS],
      shellPageRoutes: PAGE_ROUTE_PATTERNS
    })
    const loadedForFirstRoute = [...opened.scripts]
    await opened.page.evaluate((to) => {
      history.pushState(null, '', to)
      dispatchEvent(new PopStateEvent('popstate'))
    }, TASKS_ROUTE)
    await waitForRoute(opened, TASKS_ROUTE, 'Tasks')
    const chunk = routeChunks[ROUTE_KEY]
    expect(chunk, Object.keys(routeChunks).join(' ')).toBeTruthy()
    // Named by the builder rather than guessed from the bytes: this is what says the route came
    // over the wire now and not out of what the first route had already loaded.
    expect(opened.scripts.filter((path) => !loadedForFirstRoute.includes(path))).toContain(
      `/assets/${chunk}`
    )
    expect(loadedForFirstRoute).not.toContain(`/assets/${chunk}`)
    await opened.page.close()
  }, 60_000)
})

// The shell has no provider replies, so this suite does not claim taps on provider-backed controls.
