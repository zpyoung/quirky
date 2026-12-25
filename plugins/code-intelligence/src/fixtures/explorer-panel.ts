/* oxlint-disable anti-slop/no-module-mocking -- Vitest support for the tests of the System Explorer panel, not shipped code. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { listProjects } from '../explorer/explorer-indexes'
import { explorerCaller } from './explorer-caller'
import { indexedWorkspace } from './indexed-workspace'

type Input = Record<string, unknown>
type Slot = { slotId: string; projectKey: string; workspaceKey?: string; resourceId?: string }

const bridge = vi.hoisted(() => ({
  slot: (_target: Slot) => {},
  capture: (): unknown => null,
  /** What the panel does every few seconds while it is open. */
  recheck: () => {},
  restore: (_saved: unknown) => {},
  invoke: vi.fn<(command: string, input: Input) => Promise<unknown>>()
}))
vi.mock('@quirky/plugin-sdk/panel', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  invoke: bridge.invoke,
  onPanelShown: () => {},
  onPanelSlot: (handler: typeof bridge.slot) => {
    bridge.slot = handler
  },
  registerView: (_version: number, capture: () => unknown, restore: typeof bridge.restore) => {
    bridge.capture = capture
    bridge.restore = restore
  }
}))

/** Stands in for the bridge between the panel and the host. */
export const panel = bridge

export const find = <T extends Element>(selector: string) => document.querySelector<T>(selector)!
export const items = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')]
export const nameOf = (node: Element | null) => node?.querySelector('.name')?.textContent
export const names = () => items().map(nameOf)
export const itemNamed = (name: string) => items().find((node) => nameOf(node) === name)!
export const focused = () => nameOf(document.activeElement)
export const feedback = () => find('#feedback').textContent
export const calls = (command: string) =>
  panel.invoke.mock.calls.filter(([name]) => name === command)
export const button = (name: string) =>
  [...document.querySelectorAll('button')].find(({ textContent }) => textContent === name)!

export function press(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
  document.activeElement!.dispatchEvent(event)
}

export const settled = () =>
  vi.waitFor(() => {
    expect(document.querySelector('[aria-busy]')).toBeNull()
  })

/** Waits for every answer that is on its way, and for what the panel asks because of one. */
export async function answered() {
  const { results } = panel.invoke.mock
  for (let known = -1; known !== results.length;) {
    known = results.length
    await Promise.allSettled(results.map(({ value }) => value))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

export async function search(question: string) {
  find<HTMLInputElement>('#question').value = question
  find<HTMLFormElement>('#search').dispatchEvent(new Event('submit', { cancelable: true }))
  await settled()
}

export async function loadPanel(saved?: unknown) {
  const html = readFileSync(join(import.meta.dirname, '../ui/explorer.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  // The panel of an earlier test would go on asking about a document that is gone.
  const timer = vi.spyOn(globalThis, 'setInterval').mockImplementationOnce((handler) => {
    panel.recheck = handler
    return setTimeout(() => {}, 0)
  })
  await import('../ui/explorer.js')
  timer.mockRestore()
  if (saved !== undefined) {
    panel.restore(saved)
  }
  await settled()
}

export async function openPanelOver(
  workspace: Parameters<typeof explorerCaller>[0],
  kind?: Parameters<typeof explorerCaller>[1]
) {
  const caller = explorerCaller(workspace, kind)
  panel.invoke.mockImplementation(async (command, input) =>
    command === 'explorer.projects' ? listProjects(caller.context()) : caller.ask(command, input)
  )
  await loadPanel()
  return caller
}

/** The panel over the real commands, which read an index of these files. */
export async function openPanel(files: Record<string, string>, { indexed = true } = {}) {
  const workspace = indexedWorkspace(files)
  const generationId = indexed ? await workspace.refresh() : null
  return { ...workspace, ...(await openPanelOver(workspace)), generationId }
}
