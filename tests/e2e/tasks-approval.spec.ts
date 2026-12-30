import { execFileSync } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@stablyai/playwright-test'
import { z } from 'zod'
import { createBridgeInitFrame } from '../../mobile/src/mobile-web-shell/bridge/bridge-init-frame'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'

const ROUTE = '/h/[hostId]/tasks'
const TITLE = 'Keep the search filter when switching workspaces'
const REPO = 'Tasks Approval'
const SLUG = 'e2e-quirky/tasks-approval'
const WORKSPACE = 'tasks-approval-evidence'
const MARKER = '.tasks-approval-ran'
const SETUP = `printf approved > ${MARKER}`
const LONG_SETUP = [
  'printf "%s\\n" "Preparing the workspace for the search-filter regression fixture"',
  'mkdir -p .cache/tasks-approval/search-filter-regression',
  'printf "%s\\n" "Checking local fixtures and staging the search index"',
  'printf "%s\\n" "Everything is ready; the workspace can start without network access"',
  SETUP
].join('\n')
const HEADING = `Run setup from ${REPO}?`
const TASKS_GRANTS = ['navigate', 'storage', 'externalLink', 'haptics', 'native.clipboard.write']
const createdWorkspace = z.object({ worktree: z.object({ path: z.string() }) })
const requestFrame = z.object({
  id: z.string(),
  method: z.string(),
  params: z.unknown().optional()
})

test.use({ channel: 'chrome', headless: true, reducedMotion: 'reduce' })

async function prepareRepo(info: TestInfo, state: 'populated' | 'long') {
  const repo = info.outputPath('repo')
  const bin = info.outputPath('bin')
  await Promise.all([mkdir(repo, { recursive: true }), mkdir(bin, { recursive: true })])
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
  git('init', '-b', 'main')
  git('config', 'user.name', 'Tasks Approval Fixture')
  git('config', 'user.email', 'tasks-approval@example.test')
  git('remote', 'add', 'origin', `https://github.com/${SLUG}.git`)
  const setup = state === 'long' ? LONG_SETUP : SETUP
  await writeFile(
    join(repo, 'quirky.yaml'),
    `scripts:\n  setup: |\n    ${setup.replaceAll('\n', '\n    ')}\n`
  )
  git('add', 'quirky.yaml')
  git('commit', '-m', 'Add workspace setup fixture')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')

  // External GitHub CLI fixture only. The paired host resolves the repository, reads quirky.yaml,
  // stores trust and creates the workspace through its normal RPCs.
  const issue = {
    id: 42,
    number: 42,
    title: TITLE,
    body: 'Keep the current search filter when switching to a new workspace.',
    state: 'open',
    html_url: `https://github.com/${SLUG}/issues/42`,
    repository_url: `https://api.github.com/repos/${SLUG}`,
    labels: [],
    assignees: [],
    user: { login: 'e2e' },
    created_at: '2026-12-01T12:00:00Z',
    updated_at: '2026-12-01T12:00:00Z'
  }
  await writeFile(
    join(bin, 'gh'),
    `#!/usr/bin/env node
const args = process.argv.slice(2)
const issue = ${JSON.stringify(issue)}
const endpoint = args.find((arg) => arg === 'user' || arg === 'rate_limit' || arg.startsWith('repos/') || arg.startsWith('search/issues'))
function json(result) { console.log(JSON.stringify(result)) }
if (args[0] === '--version') console.log('gh version 2.83.0')
else if (args[0] === 'auth' && args[1] === 'status') console.error('Logged in to github.com account e2e')
else if (args[0] === 'api' && endpoint === 'user') json({ login: 'e2e' })
else if (args[0] === 'api' && endpoint === 'rate_limit') json({ resources: { core: { remaining: 5000 }, search: { remaining: 30 } } })
else if (args[0] === 'api' && endpoint?.startsWith('search/issues')) {
  const filter = args[args.indexOf('--jq') + 1]
  if (filter === '.items') json([issue])
  else if (filter === '.total_count') json(1)
  else json({ total_count: 1, incomplete_results: false, items: [issue] })
}
else if (args[0] === 'api' && endpoint === 'repos/${SLUG}/issues/42') json(issue)
else if (args[0] === 'api' && endpoint === 'repos/${SLUG}') json({ full_name: '${SLUG}', default_branch: 'main', fork: false })
else if (args[0] === 'api' && endpoint?.startsWith('repos/${SLUG}/issues/42/comments')) json([])
else { console.error('Unscripted GitHub fixture call:', args.join(' ')); process.exitCode = 1 }
`,
    { mode: 0o755 }
  )
  return { repo, setup, bin }
}

async function openTasks(
  page: Page,
  origin: string,
  phone: PairedMobileClient,
  theme: 'light' | 'dark',
  beforeReply: (method: string) => Promise<void>,
  onCreated: (path: string) => void
) {
  const hostId = 'tasks-approval-host'
  const init = createBridgeInitFrame({
    sessionId: 'tasks-approval-session',
    buildId: 'tasks-approval-build',
    connection: {
      state: 'connected',
      reconnectAttempt: 0,
      lastConnectedAt: 1,
      lastInboundAt: 1,
      generation: 0
    },
    host: { id: hostId, name: 'Studio Mac', endpoint: 'ws://127.0.0.1', lastConnected: 1 },
    route: { pathname: `/h/${hostId}/tasks`, params: { taskSource: 'github' } },
    pageRoutes: ['/h/[hostId]', ROUTE],
    granted: ['fault', ...TASKS_GRANTS],
    storage: {},
    colorScheme: theme
  })
  await page.exposeFunction('forwardTasksApprovalRequest', async (raw: unknown) => {
    const { id, method, params } = requestFrame.parse(raw)
    const reply = await phone.request(method, params, 60_000)
    if (!reply.ok) {
      console.warn(`Tasks fixture ${method}: ${reply.error.code}: ${reply.error.message}`)
    }
    await beforeReply(method)
    if (reply.ok && method === 'worktree.create') {
      onCreated(createdWorkspace.parse(reply.result).worktree.path)
    }
    return { ...reply, id }
  })
  // Only the native WebView message port is replaced, as in the phone-page harness. No Tasks
  // state or RPC response is invented here; approval and workspace creation go to the owner.
  await page.addInitScript((frame) => {
    const port: {
      onmessage: ((event: { data: string }) => void) | null
      postMessage: (raw: string) => void
    } = {
      onmessage: null,
      postMessage(raw) {
        const message = JSON.parse(raw)
        const send = (data: unknown) => port.onmessage?.({ data: JSON.stringify(data) })
        if (message.type === 'ready') {
          queueMicrotask(() => send(frame))
        } else if (message.type === 'request') {
          const forward = Reflect.get(window, 'forwardTasksApprovalRequest')
          void forward(message).then(
            (payload: unknown) => send({ v: frame.v, type: 'reply', id: message.id, payload }),
            (error: Error) =>
              send({
                v: frame.v,
                type: 'error',
                id: message.id,
                error: {
                  category: 'HostTransport',
                  message: error.message,
                  isRpcDeliveryUnknown: true
                }
              })
          )
        }
      }
    }
    Reflect.set(window, 'quirkyBridge', port)
  }, init)
  await page.goto(origin)
  await page.getByText(TITLE, { exact: true }).click({ timeout: 30_000 })
  await page.getByText('Create Workspace', { exact: true }).click()
  const name = page.getByPlaceholder('Workspace name', { exact: true })
  await expect(name).toBeFocused()
  await name.fill(WORKSPACE)
  const form = name.locator('..').locator('..').locator('..')
  await expect(form.getByText('Blank Terminal', { exact: true })).toBeVisible()
  // The form title and submit label are both Create Workspace; only the latter is a Pressable.
  const submit = form.getByText('Create Workspace', { exact: true }).last()
  return { submit, form }
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  const path = info.outputPath('appearance-screenshots', `${name}.png`)
  await page.screenshot({ path, animations: 'disabled', caret: 'hide' })
  await info.attach(name, { path, contentType: 'image/png' })
}

for (const state of ['populated', 'long'] as const) {
  test(`mobile Tasks ${state} setup approval: real owner latency and workspace creation`, async ({
    browser
  }, info) => {
    test.setTimeout(180_000)
    const { repo, setup, bin } = await prepareRepo(info, state)
    const host = await launchHeadlessPairedRuntimeHost({
      pairingScope: 'mobile',
      extraEnv: { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` },
      initialSettings: {
        defaultTaskSource: 'github',
        defaultTaskViewPreset: 'issues',
        defaultTuiAgent: 'blank',
        defaultAgentOpensChat: false
      }
    })
    const phone = pairMobileClient(host.offer)
    const review = new EventEmitter()
    let holdReview = state === 'long'
    let workspacePath: string | undefined
    try {
      await host.client.call('repo.add', { path: repo, kind: 'git', displayName: REPO })
      // As in phone-page-window.ts, Playwright compiles static imports to CommonJS, which
      // cannot load the harness with its ESM import.meta.
      const { createBundleServer, readShellCsp } =
        await import('../../config/scripts/mobile-web-app-render-harness.mjs')
      const { origin, server } = await createBundleServer({
        outDir: join(process.cwd(), 'out', 'mobile-web'),
        cspHeader: await readShellCsp(),
        documentHeaders: undefined,
        transformChunk: undefined,
        handleRequest: undefined
      })
      try {
        for (const theme of state === 'long' ? (['dark'] as const) : (['light', 'dark'] as const)) {
          const page = await browser.newPage({
            colorScheme: theme,
            viewport: { width: state === 'long' ? 320 : 390, height: 844 },
            isMobile: true,
            hasTouch: true
          })
          try {
            const { submit, form } = await openTasks(
              page,
              origin,
              phone,
              theme,
              async (method) => {
                if (holdReview && method === 'repo.hooks') {
                  await once(review, 'release')
                }
              },
              (path) => {
                workspacePath = path
              }
            )
            await submit.click()
            const heading = page.getByText(HEADING, { exact: true })
            if (holdReview) {
              await expect
                .poll(() => review.listenerCount('release'), { timeout: 20_000 })
                .toBeGreaterThan(0)
              const pending = form.getByRole('progressbar').locator('..')
              await expect(pending).toHaveAttribute('aria-disabled', 'true')
              await expect(form.getByPlaceholder('Workspace name')).toHaveValue(WORKSPACE)
              expect(workspacePath).toBeUndefined()
              await expect(heading).toHaveCount(0)
              holdReview = false
              review.emit('release')
            }
            await expect(heading).toBeVisible({ timeout: 20_000 })
            const sheet = page.getByTestId('tasks-setup-approval')
            await expect(sheet.getByText(TITLE, { exact: true })).toBeVisible()
            await expect(sheet.getByText(/#42/)).toBeVisible()
            await expect(
              sheet.getByText(/on the workspace host before the workspace starts/)
            ).toBeVisible()
            await expect(page.getByText('Setup script', { exact: true })).toBeVisible()
            await expect(page.getByText(setup, { exact: true })).toBeVisible()
            await expect(
              page.getByRole('button', { name: /^Trust this repository and run/ })
            ).toContainText(/archive.*future changes/)
            await expect(page.getByRole('button', { name: "Don't run" })).toBeVisible()
            const approve = page.getByRole('button', { name: /^Run and trust this version/ })
            await expect(approve).toBeVisible()
            if (state === 'long') {
              await capture(page, info, 'tasks-approval-dark-narrow-long')
            } else {
              await capture(page, info, `tasks-approval-${theme}-regular-populated`)
              await page.setViewportSize({ width: 320, height: 844 })
              await capture(page, info, `tasks-approval-${theme}-narrow-populated`)
            }
            if (theme === 'dark') {
              await approve.click()
              await expect(heading).toBeHidden()
              await expect.poll(() => workspacePath, { timeout: 45_000 }).toBeTruthy()
              const path = join(z.string().parse(workspacePath), MARKER)
              await expect
                .poll(() => readFile(path, 'utf8').catch(() => ''), { timeout: 20_000 })
                .toBe('approved')
            }
          } finally {
            await page.close()
          }
        }
      } finally {
        server.close()
      }
    } finally {
      review.emit('release')
      phone.dispose()
      await host.dispose()
    }
  })
}
