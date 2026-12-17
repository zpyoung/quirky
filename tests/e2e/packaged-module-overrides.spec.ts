/// <reference lib="es2024.promise" />
import type {} from '../../src/preload/api-types'
import type { CDPSession, ElectronApplication, Locator, Page } from '@stablyai/playwright-test'
import { runProcess } from '@quirky/process-host'
import { constants, closeSync, openSync, writeSync } from 'node:fs'
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { LabDriver, LabResult } from '../../config/module-lab/driver.mjs'
import { quotePosixShell } from '../../src/shared/shell-argument-quoting'
import { expect, test as appTest } from './helpers/quirky-app'
import { worktreeRowSurface } from './worktree-row-locators'

const SIDEBAR = 'src/renderer/src/components/sidebar'
const MODULES = { A: `${SIDEBAR}/SidebarFilter.tsx`, B: `${SIDEBAR}/FilterToggleRow.tsx` }
const ROOTS = ['A', 'B'] as const
const BOARD = 'Workspace board'
const SEARCH = 'Search projects...'
const ROW = 'Hide CLI-created'
const ALPHA = 'Alpha Module Lab'
const BETA = 'Beta Module Lab'
const QUERY = 'Alpha'
const MENU_SELECTOR = '[role="menu"][data-workspace-board-preserve-open]'
const TIMEOUT = 7_000
const reportDirectory = process.env.QUIRKY_LAB_REPORT_DIR

type Root = (typeof ROOTS)[number]
type Sample = {
  phase: 'warmup' | 'alternating' | 'burst' | 'stress'
  marker: string
  root: Root
  writeAt: number
  compileEndAt: number
  submittedAt: number
  ackedAt: number
  observedAt: number
  saveToPaintMs: number
  compileMs: number
  compileToSubmitMs: number
  submitToAckMs: number
  submitToPaintMs: number
}
type Report = {
  sourceSha?: string
  runtime?: unknown
  timings: Sample[]
  burstMs: number[]
  events: { label: string; at: number; value?: unknown }[]
  memory: unknown[]
  errors: string[]
}
type Proof = {
  directory: string
  artifacts: string
  projects: { path: string; displayName: string }[]
  source: Record<Root, string>
  report: Report
}

async function git(args: string[], cwd = process.cwd()): Promise<string> {
  const result = await runProcess({ program: 'git', args, cwd, timeoutMs: 45_000 })
  expect(result.code, `git ${args.join(' ')}: ${result.stderr}`).toBe(0)
  return result.stdout.trim()
}

function replaceOnce(source: string, anchor: string, replacement: string): string {
  const index = source.indexOf(anchor)
  if (index === -1 || source.includes(anchor, index + anchor.length)) {
    throw new Error(`Expected one source anchor: ${anchor}`)
  }
  return source.replace(anchor, replacement)
}

function editSource(proof: Proof, root: Root, marker: string): string {
  if (root === 'A') {
    const title = "{translate('auto.components.sidebar.SidebarFilter.5f7085a077', 'Projects')}"
    return replaceOnce(proof.source.A, title, `${title}{' ${marker}'}`)
  }
  return replaceOnce(proof.source.B, '{label}', `{label}{' ${marker}'}`)
}

const test = appTest.extend<{ proof: Proof }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright requires destructured fixture dependencies.
  proof: async ({}, provide, testInfo) => {
    if (!reportDirectory) {
      throw new Error('QUIRKY_LAB_REPORT_DIR is required for the packaged module experiment')
    }
    const artifacts = resolve(reportDirectory, 'nested-overrides')
    await mkdir(artifacts, { recursive: true })
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-module-lab-')))
    const report: Report = { timings: [], burstMs: [], events: [], memory: [], errors: [] }
    const created: string[] = []
    const cleanupErrors: unknown[] = []
    try {
      expect(process.env.GITHUB_ACTIONS, 'private CI proof').toBe('true')
      expect(process.platform, 'the proof must use the macOS package').toBe('darwin')
      const executable = process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE
      if (!executable) {
        throw new Error('QUIRKY_E2E_PACKAGED_EXECUTABLE is required; refusing a development launch')
      }
      await access(executable, constants.X_OK)
      report.sourceSha = await git(['rev-parse', 'HEAD'])
      const source = { A: '', B: '' }
      for (const root of ROOTS) {
        const checkout = join(directory, root)
        await git([
          '-c',
          'core.hooksPath=/dev/null',
          'worktree',
          'add',
          '--detach',
          checkout,
          report.sourceSha
        ])
        created.push(checkout)
        source[root] = await readFile(join(checkout, MODULES[root]), 'utf8')
        const header = join(checkout, SIDEBAR, 'WorkspaceKanbanDrawerHeader.tsx')
        const heading = "                'Workspace board'\n              )}"
        await writeFile(
          header,
          replaceOnce(await readFile(header, 'utf8'), heading, `${heading}{' UNSELECTED-${root}'}`)
        )
      }
      const projects = [ALPHA, BETA].map((displayName, index) => ({
        path: join(directory, `project-${index}`),
        displayName
      }))
      for (const project of projects) {
        await git(['init', '-b', 'main', project.path])
        await git(
          [
            '-c',
            'user.name=E2E',
            '-c',
            'user.email=e2e@test.local',
            'commit',
            '--allow-empty',
            '-m',
            'Seed project'
          ],
          project.path
        )
      }
      await provide({ directory, artifacts, projects, source, report })
    } finally {
      for (const checkout of created) {
        try {
          await git(['worktree', 'remove', '--force', checkout])
        } catch (error) {
          cleanupErrors.push(error)
        }
      }
      await rm(directory, { recursive: true, force: true }).catch((error) =>
        cleanupErrors.push(error)
      )
      report.errors.push(
        ...testInfo.errors.map((error) => error.stack ?? error.message ?? String(error))
      )
      report.errors.push(...cleanupErrors.map(String))
      await writeFile(join(artifacts, 'nested-proof.json'), `${JSON.stringify(report, null, 2)}\n`)
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, 'Module experiment cleanup failed')
    }
  },
  quirkyAppExtraEnv: async ({ proof }, provide) => {
    await provide({ QUIRKY_LAB_DIR: proof.directory })
  }
})

async function addProjects(page: Page, projects: Proof['projects']): Promise<string> {
  const worktreeIds = await page.evaluate(async (inputs) => {
    const ids: string[] = []
    for (const input of inputs) {
      const result = await window.api.repos.add(input)
      if ('error' in result) {
        throw new Error(result.error)
      }
      const primary = (await window.api.worktrees.list({ repoId: result.repo.id })).find(
        (worktree) => worktree.isMainWorktree
      )
      if (!primary) {
        throw new Error(`No primary workspace in ${input.path}`)
      }
      ids.push(primary.id)
    }
    return ids
  }, projects)
  const [primary, secondary] = worktreeIds
  if (!primary || !secondary || primary === secondary) {
    throw new Error(`Expected two distinct seeded workspaces: ${worktreeIds.join(', ')}`)
  }
  for (const id of [primary, secondary]) {
    await expect(worktreeRowSurface(page, id)).toBeVisible({ timeout: TIMEOUT })
  }
  return primary
}

function terminalPane(page: Page): Locator {
  return page.locator('.pane[data-pty-id]:visible')
}

async function terminalIdentity(page: Page, receipt: string) {
  const pane = terminalPane(page)
  await expect(pane).toHaveAttribute('data-pty-id', /\S+/, { timeout: TIMEOUT })
  const ptyId = await pane.getAttribute('data-pty-id')
  await pane.locator('.xterm-helper-textarea').focus({ timeout: TIMEOUT })
  await page.keyboard.type(`printf '%s|%s\\n' "$$" "$(tty)" > ${quotePosixShell(receipt)}`)
  await page.keyboard.press('Enter')
  let contents = ''
  await expect
    .poll(
      async () => {
        contents = await readFile(receipt, 'utf8').catch((error) => {
          if (error.code === 'ENOENT') {
            return ''
          }
          throw error
        })
        return contents
      },
      { timeout: TIMEOUT, message: 'real PTY must execute the shell probe' }
    )
    .toMatch(/^\d+\|\/dev\/\S+\s*$/)
  const [pid, tty] = contents.trim().split('|')
  if (!pid || !tty) {
    throw new Error(`Invalid terminal receipt: ${contents}`)
  }
  return { ptyId, pid, tty, process: await processIdentity(pid) }
}

async function processIdentity(pid: string): Promise<string> {
  const result = await runProcess({
    program: '/bin/ps',
    args: ['-p', pid, '-o', 'pid=', '-o', 'lstart=', '-o', 'tty=', '-o', 'comm='],
    timeoutMs: 2_000
  })
  expect(result.code, `terminal PID ${pid} must still be alive: ${result.stderr}`).toBe(0)
  const identity = result.stdout.trim()
  expect(identity).toContain(pid)
  return identity
}

function boardFilter(page: Page) {
  const board = page.getByRole('dialog', { name: BOARD, exact: true })
  const trigger = board.getByRole('button', { name: /^(Filter workspaces|Edit filters)/ })
  const menu = page.locator(MENU_SELECTOR)
  return { board, trigger, menu, input: menu.getByPlaceholder(SEARCH, { exact: true }) }
}

function switchRow(menu: Locator, marker?: string) {
  return menu.getByRole('switch', { name: marker ? `${ROW} ${marker}` : ROW, exact: true })
}

async function clickSwitchOnce(row: Locator): Promise<string> {
  const observer = await row.evaluateHandle((element) => {
    const previous = element.getAttribute('aria-checked')
    const mutations: (string | null)[] = []
    const monitor = new MutationObserver((records) => {
      mutations.push(...records.map((record) => record.oldValue))
    })
    monitor.observe(element, {
      attributes: true,
      attributeFilter: ['aria-checked'],
      attributeOldValue: true
    })
    return { previous, mutations, monitor }
  })
  try {
    const previous = await observer.evaluate((record) => record.previous)
    expect(previous).toMatch(/^(true|false)$/)
    const next = previous === 'false' ? 'true' : 'false'
    await row.click({ timeout: TIMEOUT })
    await expect(row).toHaveAttribute('aria-checked', next, { timeout: TIMEOUT })
    expect(
      await observer.evaluate(({ mutations }) => mutations),
      'one click must cause one checked transition'
    ).toEqual([previous])
    return next
  } finally {
    await observer.evaluate(({ monitor }) => monitor.disconnect())
    await observer.dispose()
  }
}

async function openLiveQuery(page: Page) {
  const { board, trigger, menu, input } = boardFilter(page)
  await expect(board.getByRole('heading', { name: BOARD, exact: true })).toBeVisible({
    timeout: TIMEOUT
  })
  await trigger.click({ timeout: TIMEOUT })
  await expect(menu.getByRole('option')).toHaveCount(2, { timeout: TIMEOUT })
  for (const name of [ALPHA, BETA]) {
    await expect(menu.getByRole('option', { name, exact: true })).toBeVisible({ timeout: TIMEOUT })
  }
  await input.fill(QUERY, { timeout: TIMEOUT })
  const refocus = async (): Promise<void> => {
    await input.focus({ timeout: TIMEOUT })
    for (let i = 0; i < QUERY.length; i++) {
      await input.press('ArrowRight')
    }
    await input.press('ArrowLeft')
    await input.press('Shift+ArrowLeft')
  }
  await refocus()
  const original = await input.elementHandle({ timeout: TIMEOUT })
  const snapshot = () =>
    original.evaluate((node, selector) => {
      if (!(node instanceof HTMLInputElement)) {
        throw new Error('Project search is not an input')
      }
      const content = node.closest(selector)
      return {
        connected: node.isConnected,
        focused: document.activeElement === node,
        value: node.value,
        start: node.selectionStart,
        end: node.selectionEnd,
        direction: node.selectionDirection,
        menuOpen: content?.getAttribute('data-state'),
        matches: [...(content?.querySelectorAll('[role="option"]') ?? [])]
          .filter((item) => item.getClientRects().length > 0)
          .map((item) => item.textContent?.trim())
      }
    }, MENU_SELECTOR)
  const baseline = await snapshot()
  expect(baseline).toMatchObject({
    connected: true,
    focused: true,
    value: QUERY,
    start: QUERY.length - 2,
    end: QUERY.length - 1,
    menuOpen: 'open',
    matches: [ALPHA]
  })
  return {
    baseline,
    refocus,
    async check() {
      expect(await snapshot(), 'original input, caret, open menu and project matches').toEqual(
        baseline
      )
    },
    async close() {
      try {
        await trigger.click({ timeout: TIMEOUT })
        await expect(menu).toBeHidden({ timeout: TIMEOUT })
      } finally {
        await original.dispose()
      }
    }
  }
}

async function markers(
  page: Page,
  query: { check(): Promise<void> },
  a?: string,
  b?: string
): Promise<void> {
  const { board, trigger, menu } = boardFilter(page)
  await expect(board.getByRole('heading', { name: BOARD, exact: true })).toBeVisible({
    timeout: TIMEOUT
  })
  await expect(trigger).toHaveAttribute('aria-expanded', 'true', { timeout: TIMEOUT })
  await expect(menu.getByText(a ? `Projects ${a}` : 'Projects', { exact: true })).toBeVisible({
    timeout: TIMEOUT
  })
  await expect(switchRow(menu, b)).toBeVisible({ timeout: TIMEOUT })
  await expect(page.getByText(/UNSELECTED-[AB]/)).toHaveCount(0, { timeout: TIMEOUT })
  await query.check()
}

async function observeAfterFrame(page: Page, root: Root, marker: string): Promise<number> {
  const expected = `${root === 'A' ? 'Projects' : ROW} ${marker}`
  const handle = await page.waitForFunction(
    ({ selector, expected }) =>
      [...document.querySelectorAll(selector)].find(
        (node) => node.textContent?.trim() === expected && node.getClientRects().length > 0
      ),
    { selector: `${MENU_SELECTOR} ${root === 'A' ? 'span' : 'button[role="switch"]'}`, expected },
    { timeout: TIMEOUT }
  )
  try {
    const visibleText = await handle.evaluate(async (node) => {
      const frame = Promise.withResolvers<void>()
      requestAnimationFrame(() => requestAnimationFrame(() => frame.resolve()))
      await frame.promise
      return node?.isConnected && node.getClientRects().length ? node.textContent?.trim() : null
    })
    const observedAt = performance.now()
    expect(visibleText).toBe(expected)
    return observedAt
  } finally {
    await handle.dispose()
  }
}

async function runtimeStats(page: Page) {
  return page.evaluate(() => {
    const lab: unknown = Reflect.get(window, '__moduleLab')
    if (!lab || typeof lab !== 'object' || !('stats' in lab) || typeof lab.stats !== 'function') {
      throw new Error('Packaged lab renderer did not expose its read-only statistics')
    }
    const stats: {
      active: number
      families: number
      updates: number
      scripts: number
      retained: number
    } = lab.stats()
    return {
      ...stats,
      styles: document.styleSheets.length + document.adoptedStyleSheets.length
    }
  })
}

async function sampleMemory(
  page: Page,
  app: ElectronApplication,
  cdp: CDPSession,
  swap: number | string
) {
  // Idle before every forced-GC sample; this also drains transient script-loader bookkeeping.
  await delay(250)
  await cdp.send('HeapProfiler.collectGarbage')
  const heap = await cdp.send('Runtime.getHeapUsage')
  const dom = await cdp.send('Memory.getDOMCounters')
  const processes = await app.evaluate(({ app }) => app.getAppMetrics())
  return {
    swap,
    heap,
    dom,
    processes,
    runtime: await runtimeStats(page),
    workers: page.workers().map((worker) => worker.url()),
    // DOM listeners are measured by CDP, not Zustand subscriptions. The packaged app has no store hook.
    storeSubscriptions: null,
    // The experiment's compiler runs in the Playwright worker, not in Electron.
    driverAndHarness: process.memoryUsage()
  }
}

async function snapshotHeap(cdp: CDPSession, path: string): Promise<void> {
  const fd = openSync(path, 'w')
  const onChunk = ({ chunk }: { chunk: string }): void => {
    writeSync(fd, chunk)
  }
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk)
  try {
    await cdp.send('HeapProfiler.takeHeapSnapshot')
  } finally {
    cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk)
    closeSync(fd)
  }
}

// Not discovered by ordinary E2E runs; an experiment invocation must execute this proof, not skip it.
if (reportDirectory !== undefined) {
  test.describe.configure({ timeout: 12 * 60_000 })
  test('preserves a live packaged workspace while independently swapping real nested modules', async ({
    electronApp,
    proof
  }) => {
    const { report } = proof
    const log = (label: string, value?: unknown): void => {
      report.events.push({ label, at: performance.now(), value })
    }
    const child = electronApp.process()
    child.stdout?.on('data', (chunk) => log('main.stdout', String(chunk)))
    child.stderr?.on('data', (chunk) => log('main.stderr', String(chunk)))
    const page = await electronApp.firstWindow({ timeout: 25_000 })
    const navigations: string[] = []
    const rendererErrors: string[] = []
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        navigations.push(frame.url())
        log('main-frame-navigation', frame.url())
      }
    })
    page.on('pageerror', (error) => {
      rendererErrors.push(error.stack ?? error.message)
      log('pageerror', error.stack ?? error.message)
    })
    page.on('crash', () => {
      rendererErrors.push('Renderer crashed')
      log('renderer-crash')
    })
    page.on('console', (message) => {
      if (message.type() === 'warning' || message.type() === 'error') {
        log(`console.${message.type()}`, { text: message.text(), location: message.location() })
      }
    })
    const screenshot = (name: string) =>
      page.screenshot({ path: join(proof.artifacts, `${name}.png`), timeout: 5_000 })
    let lab: LabDriver | undefined
    try {
      await page.waitForLoadState('domcontentloaded', { timeout: TIMEOUT })
      const packaged = await electronApp.evaluate(({ app }) => ({
        isPackaged: app.isPackaged,
        appPath: app.getAppPath(),
        executable: process.execPath,
        electron: process.versions.electron,
        userData: app.getPath('userData')
      }))
      report.runtime = packaged
      log('initial-document', page.url())
      expect(packaged.isPackaged).toBe(true)
      expect(packaged.appPath).toBe(join(dirname(packaged.executable), '../Resources/app.asar'))
      expect(await realpath(packaged.executable)).toBe(
        await realpath(process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE ?? '')
      )
      expect(fileURLToPath(page.url())).toBe(join(packaged.appPath, 'out/renderer/lab.html'))
      await expect
        .poll(() => page.evaluate(() => typeof Reflect.get(window, '__moduleLab')), {
          timeout: TIMEOUT
        })
        .toBe('object')
      const win = await electronApp.browserWindow(page)
      const rendererPid = await win.evaluate((window) => window.webContents.getOSProcessId())
      expect(rendererPid).toBeGreaterThan(0)
      expect(await win.evaluate((window) => window.isVisible())).toBe(false)
      const document = await page.evaluateHandle(() => window.document)
      const initialNavigations = navigations.length
      const boardButton = page.getByRole('button', { name: BOARD, exact: true })
      await expect(page.locator('[data-sidebar-header-actions]')).toBeVisible({ timeout: TIMEOUT })
      const primary = await addProjects(page, proof.projects)
      await worktreeRowSurface(page, primary).click({ timeout: TIMEOUT })
      const terminal = await terminalIdentity(page, join(proof.directory, 'terminal-before'))
      log('baseline-identities', { rendererPid, terminal })
      const checkIdentities = async (): Promise<void> => {
        expect(
          navigations.slice(initialNavigations),
          'no main-frame navigation after startup'
        ).toEqual([])
        expect(rendererErrors, 'uncaught renderer errors').toEqual([])
        expect(await document.evaluate((original) => original === window.document)).toBe(true)
        expect(await win.evaluate((window) => window.webContents.getOSProcessId())).toBe(
          rendererPid
        )
        expect(await terminalPane(page).getAttribute('data-pty-id', { timeout: TIMEOUT })).toBe(
          terminal.ptyId
        )
        expect(await processIdentity(terminal.pid)).toBe(terminal.process)
      }

      await boardButton.click({ timeout: TIMEOUT })
      let query = await openLiveQuery(page)
      await markers(page, query)
      log('baseline-query', query.baseline)
      await screenshot('01-baseline')
      const cdp = await page.context().newCDPSession(page)
      const baseline = await sampleMemory(page, electronApp, cdp, 'installed')
      report.memory.push(baseline)

      // Ordinary E2E workers must not load the experiment's compiler.
      const { startLab } = await import('../../config/module-lab/driver.mjs')
      const driver = await startLab(proof.directory)
      lab = driver
      const status = async (label: string, pending: Promise<LabResult>, expected = 'ok') => {
        const result = await pending
        log(label, result)
        expect(result.status, `${label}: ${result.detail ?? result.status}`).toBe(expected)
        return result
      }
      const attach = async (root: Root, marker: string): Promise<void> => {
        await writeFile(join(proof.directory, root, MODULES[root]), editSource(proof, root, marker))
        await status(`attach ${marker}`, driver.attach(root, MODULES[root]))
      }
      const save = (root: Root, marker: string, gate?: Promise<void>) =>
        driver.save(root, MODULES[root], editSource(proof, root, marker), gate)
      const detach = (root: Root) => status(`detach ${root}`, driver.detach(MODULES[root]))
      const { board, trigger, menu } = boardFilter(page)
      const closeBoard = async (): Promise<void> => {
        await board.getByRole('button', { name: 'Close', exact: true }).click({ timeout: TIMEOUT })
        await expect(board).toBeHidden({ timeout: TIMEOUT })
      }
      await attach('A', 'A1')
      await markers(page, query, 'A1')
      await attach('B', 'B1')
      await markers(page, query, 'A1', 'B1')
      await screenshot('02-parent-and-child')

      const checkedFromBoard = await clickSwitchOnce(switchRow(menu, 'B1'))
      await query.close()
      await closeBoard()
      const optionsTrigger = page.locator('[data-view-menu-trigger="filter"]')
      await optionsTrigger.click({ timeout: TIMEOUT })
      const options = page.getByRole('menu')
      const optionsRow = switchRow(options, 'B1')
      await expect(optionsRow).toHaveAttribute('aria-checked', checkedFromBoard, {
        timeout: TIMEOUT
      })
      const resetFromOptions = await clickSwitchOnce(optionsRow)
      await screenshot('03-workspace-options')
      await optionsTrigger.click({ timeout: TIMEOUT })
      await expect(options).toBeHidden({ timeout: TIMEOUT })
      await boardButton.click({ timeout: TIMEOUT })
      query = await openLiveQuery(page)
      await markers(page, query, 'A1', 'B1')
      await expect(switchRow(menu, 'B1')).toHaveAttribute('aria-checked', resetFromOptions)

      const staleGate = Promise.withResolvers<void>()
      const stale = save('A', 'A2', staleGate.promise)
      void stale.catch((error) => log('stale-save-error', String(error)))
      try {
        await status('save B2 while A2 is pending', save('B', 'B2'))
        await markers(page, query, 'A1', 'B2')
        await status('save A3 before A2 completes', save('A', 'A3'))
        await markers(page, query, 'A3', 'B2')
      } finally {
        staleGate.resolve()
      }
      await status('release older A2 last', stale, 'stale')
      await markers(page, query, 'A3', 'B2')
      const filterName = await trigger.getAttribute('aria-label')
      await clickSwitchOnce(switchRow(menu, 'B2'))
      await expect(trigger).not.toHaveAttribute('aria-label', filterName ?? '', {
        timeout: TIMEOUT
      })
      await clickSwitchOnce(switchRow(menu, 'B2'))
      await expect(trigger).toHaveAttribute('aria-label', filterName ?? '', { timeout: TIMEOUT })
      await query.refocus()
      await markers(page, query, 'A3', 'B2')
      await checkIdentities()

      const [, broken] = await Promise.all([
        status('save B3 beside a broken parent', save('B', 'B3')),
        status(
          'break A',
          driver.save('A', MODULES.A, `${editSource(proof, 'A', 'BROKEN')}\nconst =\n`),
          'error'
        )
      ])
      expect(broken.detail, 'syntax diagnostic must identify the parent source').toContain(
        'SidebarFilter.tsx'
      )
      await markers(page, query, 'A3', 'B3')
      await screenshot('04-parent-broken-child-updated')
      await status('fix A without reattaching', save('A', 'A4'))
      await markers(page, query, 'A4', 'B3')
      await status('rollback B', driver.rollback(MODULES.B))
      await markers(page, query, 'A4', 'B2')
      await detach('A')
      await markers(page, query, undefined, 'B2')
      await screenshot('05-parent-detached')
      await detach('B')
      await markers(page, query)
      await checkIdentities()

      await attach('B', 'B1')
      await markers(page, query, undefined, 'B1')
      await attach('A', 'A1')
      await markers(page, query, 'A1', 'B1')
      await detach('B')
      await markers(page, query, 'A1')
      await detach('A')
      await markers(page, query)
      await checkIdentities()

      await attach('A', 'A1')
      await attach('B', 'B1')
      await markers(page, query, 'A1', 'B1')
      await driver.probe('A', MODULES.A, 'B', MODULES.B)
      await markers(page, query, 'A1', 'B1')
      const measuredSave = async (
        root: Root,
        marker: string,
        phase: Sample['phase']
      ): Promise<Sample> => {
        const observation = observeAfterFrame(page, root, marker)
        const [result, observedAt] = await Promise.all([
          status(`save ${marker}`, save(root, marker)),
          observation
        ])
        await query.check()
        const timing = result.timing
        if (!timing) {
          throw new Error(`Driver omitted monotonic timing for ${marker}`)
        }
        expect(observedAt, `${marker} appeared before submission`).toBeGreaterThanOrEqual(
          timing.submittedAt
        )
        const sample = {
          root,
          marker,
          phase,
          ...timing,
          observedAt,
          saveToPaintMs: observedAt - timing.writeAt,
          compileMs: timing.compileEndAt - timing.writeAt,
          compileToSubmitMs: timing.submittedAt - timing.compileEndAt,
          submitToAckMs: timing.ackedAt - timing.submittedAt,
          submitToPaintMs: observedAt - timing.submittedAt
        }
        report.timings.push(sample)
        return sample
      }
      for (let i = 0; i < 10; i++) {
        const root = ROOTS[i % 2]
        await measuredSave(root, `${root}-warm-${i}`, 'warmup')
      }
      let swaps = 0
      const checkpoint = async () => {
        const sample = await sampleMemory(page, electronApp, cdp, swaps)
        report.memory.push(sample)
        await checkIdentities()
        return sample
      }
      const heap100 = join(proof.directory, 'swaps-100.heapsnapshot')
      for (let i = 0; i < 100; i++) {
        const root = ROOTS[i % 2]
        await measuredSave(root, `${root}-swap-${++swaps}`, 'alternating')
      }
      const at100 = await checkpoint()
      await snapshotHeap(cdp, heap100)
      for (let burst = 0; burst < 20; burst++) {
        const pair = await Promise.all([
          measuredSave('A', `A-swap-${++swaps}`, 'burst'),
          measuredSave('B', `B-swap-${++swaps}`, 'burst')
        ])
        report.burstMs.push(
          Math.max(...pair.map((sample) => sample.observedAt)) -
            Math.min(...pair.map((sample) => sample.writeAt))
        )
      }
      while (swaps < 500) {
        const root = ROOTS[swaps % 2]
        await measuredSave(root, `${root}-swap-${++swaps}`, 'stress')
        if (swaps < 500 && swaps % 100 === 0) {
          await checkpoint()
        }
      }
      const at500 = await checkpoint()
      const heapGrowth = at500.heap.usedSize / at100.heap.usedSize - 1
      log('heap-growth-100-to-500', heapGrowth)
      if (heapGrowth > 0.1) {
        await copyFile(heap100, join(proof.artifacts, 'swaps-100.heapsnapshot'))
        await snapshotHeap(cdp, join(proof.artifacts, 'swaps-500.heapsnapshot'))
      }
      await detach('B')
      await markers(page, query, 'A-swap-499')
      await detach('A')
      await markers(page, query)
      await screenshot('06-installed-restored')
      const restored = await sampleMemory(page, electronApp, cdp, 'restored')
      report.memory.push(restored)
      await clickSwitchOnce(switchRow(menu))
      await clickSwitchOnce(switchRow(menu))
      await query.refocus()
      await markers(page, query)
      await checkIdentities()
      await query.close()
      await closeBoard()
      expect(await terminalIdentity(page, join(proof.directory, 'terminal-after'))).toEqual(
        terminal
      )
      await checkIdentities()

      const alternating = report.timings
        .filter(({ phase }) => phase === 'alternating')
        .map(({ saveToPaintMs }) => saveToPaintMs)
        .sort((a, b) => a - b)
      const p95 = alternating[Math.ceil(alternating.length * 0.95) - 1]
      const slowestBurst = Math.max(...report.burstMs)
      log('performance-gates', { p95, slowestBurst, swaps })
      expect(report.timings).toHaveLength(510)
      expect(report.burstMs).toHaveLength(20)
      expect(restored.runtime.active).toBe(0)
      expect(restored.runtime.scripts).toBeLessThanOrEqual(baseline.runtime.scripts)
      expect(restored.runtime.retained).toBeLessThanOrEqual(baseline.runtime.retained)
      expect(at500.runtime.families).toBe(at100.runtime.families)
      expect(at500.runtime.styles).toBe(at100.runtime.styles)
      expect(at500.workers).toEqual(at100.workers)
      expect(p95, 'warm save-to-painted DOM p95 (ms)').toBeLessThan(1_000)
      expect(slowestBurst, 'slowest paired burst to painted DOM (ms)').toBeLessThan(2_000)
    } catch (error) {
      log('proof-failure', error instanceof Error ? (error.stack ?? error.message) : String(error))
      await screenshot('failure').catch((screenshotError) =>
        log('failure-screenshot-error', String(screenshotError))
      )
      throw error
    } finally {
      await lab?.close()
    }
  })
}
