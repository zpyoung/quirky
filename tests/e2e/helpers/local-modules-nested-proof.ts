/// <reference lib="es2024.promise" />
import type { CDPSession, Locator, Page } from '@stablyai/playwright-test'
import { runProcess } from '@quirky/process-host'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LOCAL_MODULE_ORIGIN } from '../../../src/shared/local-modules/artifacts'
import type {
  LocalModuleResult,
  LocalModuleStatus
} from '../../../src/shared/local-modules/control'
import { quotePosixShell } from '../../../src/shared/shell-argument-quoting'
import type { LocalModulesProductDriver } from './local-modules-product-driver'
import { replaceLocalModuleSource } from './local-modules-project'
import { expect } from './quirky-app'

export const SIDEBAR = 'src/renderer/src/components/sidebar'
export const MODULES = {
  A: `${SIDEBAR}/SidebarFilter.tsx`,
  B: `${SIDEBAR}/FilterToggleRow.tsx`,
  C: 'src/renderer/src/components/settings/ShortcutsPane.tsx'
}
export const ROOTS = ['A', 'B', 'C'] as const
const PROBE_DIRECTORY = `${SIDEBAR}/local-modules-proof`
export const BOARD = 'Workspace board'
export const SHORTCUTS_SECTION = 'section[data-settings-section="shortcuts"]'
export const SHORTCUTS_HEADING_SELECTOR = `${SHORTCUTS_SECTION} h3[data-settings-group-heading]`
export const SHORTCUTS_TITLE = 'Keyboard Shortcuts'
const SEARCH = 'Search projects...'
const ROW = 'Hide CLI-created'
export const ALPHA = 'Alpha Module Lab'
export const BETA = 'Beta Module Lab'
const QUERY = 'Alpha'
const MENU_SELECTOR = '[role="menu"][data-workspace-board-preserve-open]'
export const TIMEOUT = 7_000

export type Root = (typeof ROOTS)[number]
export type NestedProofFiles = {
  directory: string
  artifacts: string
  source: Record<Root, string>
}

export function editSource(proof: NestedProofFiles, root: Root, marker: string): string {
  switch (root) {
    case 'A': {
      const title = "{translate('auto.components.sidebar.SidebarFilter.5f7085a077', 'Projects')}"
      return replaceLocalModuleSource(proof.source.A, title, `${title}{' ${marker}'}`)
    }
    case 'B':
      return replaceLocalModuleSource(proof.source.B, '{label}', `{label}{' ${marker}'}`)
    case 'C':
      return replaceLocalModuleSource(
        proof.source.C,
        `'${SHORTCUTS_TITLE}'\n          )}`,
        `'${SHORTCUTS_TITLE}'\n          ) + ' ${marker}'}`
      )
  }
}

export async function writeSource(
  proof: NestedProofFiles,
  root: Root,
  text: string
): Promise<number> {
  await writeFile(join(proof.directory, root, MODULES[root]), text)
  return performance.now()
}

export function terminalPane(page: Page): Locator {
  return page.locator('.pane[data-pty-id]:visible')
}

export async function terminalIdentity(page: Page, receipt: string) {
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

export async function processIdentity(pid: string): Promise<string> {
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

export function boardFilter(page: Page) {
  const board = page.getByRole('dialog', { name: BOARD, exact: true })
  const trigger = board.getByRole('button', { name: /^(Filter workspaces|Edit filters)/ })
  const menu = page.locator(MENU_SELECTOR)
  return { board, trigger, menu, input: menu.getByPlaceholder(SEARCH, { exact: true }) }
}

export function switchRow(menu: Locator, marker?: string) {
  return menu.getByRole('switch', { name: marker ? `${ROW} ${marker}` : ROW, exact: true })
}

export async function clickSwitchOnce(row: Locator): Promise<string> {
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

export async function openLiveQuery(page: Page) {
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

export async function markers(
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
  await expect(page.getByText(/UNSELECTED-[ABC]/)).toHaveCount(0, { timeout: TIMEOUT })
  await query.check()
}

export async function observeStableMarker(page: Page, root: Root, marker: string): Promise<number> {
  const { selector, text } =
    root === 'C'
      ? { selector: SHORTCUTS_HEADING_SELECTOR, text: `${SHORTCUTS_TITLE} ${marker}` }
      : root === 'A'
        ? { selector: `${MENU_SELECTOR} span`, text: `Projects ${marker}` }
        : { selector: `${MENU_SELECTOR} button[role="switch"]`, text: `${ROW} ${marker}` }
  const handle = await page.waitForFunction(
    async ({ selector, text }) => {
      const matches = (node: Element): boolean =>
        node.isConnected && node.getClientRects().length > 0 && node.textContent?.trim() === text
      const node = [...document.querySelectorAll(selector)].find(matches)
      if (!node) {
        return false
      }
      for (let i = 0; i < 2; i++) {
        const frame = Promise.withResolvers<void>()
        requestAnimationFrame(() => frame.resolve())
        await frame.promise
        if (!matches(node)) {
          return false
        }
      }
      return true
    },
    { selector, text },
    { timeout: TIMEOUT }
  )
  const observedAt = performance.now()
  await handle.dispose()
  return observedAt
}

export function appliedIndex(status: LocalModuleStatus) {
  return status.windows.find(
    (window) => window.entry === 'index' && window.activeRevision === status.revision
  )
}

export async function settledStatus(driver: LocalModulesProductDriver): Promise<LocalModuleStatus> {
  let status = await driver.status()
  if (!appliedIndex(status)) {
    await expect
      .poll(
        async () => {
          status = await driver.status()
          return appliedIndex(status)
        },
        {
          timeout: TIMEOUT,
          intervals: [20, 50, 100],
          message: 'desktop index acknowledged the graph'
        }
      )
      .toBeDefined()
  }
  return status
}

export type AcceptCommand = (
  label: string,
  pending: Promise<LocalModuleResult>
) => Promise<LocalModuleResult>

export async function proveHelperGraph(
  page: Page,
  cdp: CDPSession,
  proof: NestedProofFiles,
  driver: LocalModulesProductDriver,
  accept: AcceptCommand,
  query: { check(): Promise<void>; refocus(): Promise<void> }
): Promise<void> {
  const root = join(proof.directory, 'B')
  const directory = join(root, PROBE_DIRECTORY)
  await mkdir(directory)
  const { bindingId } = await accept(
    'approve a directory before its helpers exist',
    driver.command({ action: 'attach', root, selection: PROBE_DIRECTORY })
  )
  if (!bindingId) {
    throw new Error('Directory attachment returned no binding ID')
  }
  const helpers = {
    'index.ts': "export { counter, increment } from './counter'\n",
    'counter.ts': `
      import { read } from './reader'
      export const counter = { value: 0 }
      export function increment() { counter.value++; return read() }
    `,
    'reader.ts': `
      import { counter } from './index'
      export function read() { return counter.value }
    `,
    'lazy.ts': `
      import { counter, increment } from './index'
      export const onLoad = counter.value
      export const marker = 'LAZY1'
      export function next() { return increment() }
    `,
    'ModuleGraphProbe.tsx': `
      import { useState } from 'react'
      import { counter, increment } from './index'
      const load = () => import('./lazy')

      export function ModuleGraphProbe() {
        const [result, setResult] = useState('')
        async function probe() {
          try {
            const before = counter.value
            if (increment() !== before + 1 || counter.value !== before + 1) {
              throw new Error('cycle or barrel lost its live binding')
            }
            const lazy = await load()
            if (!result && lazy.onLoad !== before + 1) {
              throw new Error('lazy module evaluated before first use')
            }
            if ((await load()) !== lazy || lazy.next() !== before + 2 || counter.value !== before + 2) {
              throw new Error('lazy import lost its namespace identity or live binding')
            }
            setResult('Graph verified: ' + lazy.marker)
          } catch (error) {
            setResult('Graph failed: ' + String(error))
          }
        }
        return (
          <>
            <button type="button" onClick={() => void probe()}>Probe module graph</button>
            <output>{result}</output>
          </>
        )
      }
    `
  }
  await Promise.all(
    Object.entries(helpers).map(([name, source]) => writeFile(join(directory, name), source))
  )
  await expect
    .poll(
      async () => {
        const binding = (await driver.status()).bindings.find(({ id }) => id === bindingId)
        return { state: binding?.state, moduleIds: binding?.moduleIds.slice().sort() }
      },
      { timeout: TIMEOUT, message: 'the approved directory discovered newly created source files' }
    )
    .toEqual({
      state: 'active',
      moduleIds: Object.keys(helpers)
        .map((name) => `${PROBE_DIRECTORY}/${name}`)
        .sort()
    })

  const editLazy = async (marker: string): Promise<void> => {
    const id = `${PROBE_DIRECTORY}/lazy.ts`
    const initial = (await driver.snapshot()).modules.find((module) => module.id === id)
    if (!initial) {
      throw new Error(`Published graph is missing ${id}`)
    }
    await writeFile(join(directory, 'lazy.ts'), helpers['lazy.ts'].replace('LAZY1', marker))
    await expect
      .poll(
        async () => {
          const updated = (await driver.snapshot()).modules.find((module) => module.id === id)
          return Boolean(updated && updated.digest !== initial.digest)
        },
        {
          timeout: TIMEOUT,
          message: `watcher published ${marker} from the existing directory grant`
        }
      )
      .toBe(true)
    await settledStatus(driver)
  }

  const annotated = replaceLocalModuleSource(
    editSource(proof, 'B', 'B1-GRAPH'),
    '  return (\n    <button',
    "  'use memo'\n  return (\n    <>\n    <button"
  )
  const child = `import { ModuleGraphProbe } from './local-modules-proof/ModuleGraphProbe'\n${replaceLocalModuleSource(
    annotated,
    '    </button>\n  )',
    `    </button>
      {label === 'Hide CLI-created' ? <ModuleGraphProbe /> : null}
    </>
  )`
  )}`
  // Read the script that the shipped renderer actually loaded. No second compiler or eval.
  const scripts = new Map<string, string>()
  const scriptParsed = ({ url, scriptId }: { url: string; scriptId: string }): void => {
    if (url.startsWith(`${LOCAL_MODULE_ORIGIN}/`)) {
      scripts.set(url, scriptId)
    }
  }
  cdp.on('Debugger.scriptParsed', scriptParsed)
  await cdp.send('Debugger.enable')
  try {
    await Promise.all([observeStableMarker(page, 'B', 'B1-GRAPH'), writeSource(proof, 'B', child)])
    const compiled = (await driver.snapshot()).modules.find(({ id }) => id === MODULES.B)
    const scriptId = compiled ? scripts.get(compiled.url) : undefined
    if (!scriptId) {
      throw new Error(`No installed artifact observed for ${MODULES.B}`)
    }
    const { scriptSource } = await cdp.send('Debugger.getScriptSource', { scriptId })
    expect(scriptSource, 'the annotated child went through the shipped React Compiler').toContain(
      'react/compiler-runtime'
    )
    await writeFile(join(proof.artifacts, 'compiler-proof.js'), scriptSource)
  } finally {
    cdp.off('Debugger.scriptParsed', scriptParsed)
    await cdp.send('Debugger.disable')
  }

  await markers(page, query, 'A1', 'B1-GRAPH')
  const { menu } = boardFilter(page)
  const probe = menu.getByRole('button', { name: 'Probe module graph', exact: true })
  await editLazy('LAZY2')
  await probe.click({ timeout: TIMEOUT })
  await expect(menu.getByText('Graph verified: LAZY2', { exact: true })).toBeVisible({
    timeout: TIMEOUT
  })
  await query.refocus()
  await markers(page, query, 'A1', 'B1-GRAPH')
  await editLazy('LAZY3')
  await expect(menu.getByText('Graph verified: LAZY2', { exact: true })).toBeVisible({
    timeout: TIMEOUT
  })
  await probe.click({ timeout: TIMEOUT })
  await expect(menu.getByText('Graph verified: LAZY3', { exact: true })).toBeVisible({
    timeout: TIMEOUT
  })
  await query.refocus()
  await markers(page, query, 'A1', 'B1-GRAPH')

  const blocked = await driver.command({ action: 'detach', id: bindingId })
  const childBinding = blocked.status.bindings.find(({ moduleIds }) =>
    moduleIds.includes(MODULES.B)
  )
  expect(blocked.status.error, 'detaching a still-imported helper is refused').toMatch(
    /required by/i
  )
  expect(childBinding).toBeDefined()
  expect(blocked.blockers).toEqual([childBinding?.id])
  await markers(page, query, 'A1', 'B1-GRAPH')
  await Promise.all([
    observeStableMarker(page, 'B', 'B1'),
    writeSource(proof, 'B', editSource(proof, 'B', 'B1'))
  ])
  await accept(
    'detach the helper after removing its only consumer',
    driver.command({
      action: 'detach',
      id: bindingId
    })
  )
  await markers(page, query, 'A1', 'B1')
}
