import { afterEach, expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@quirky/plugin-sdk/panel', () => ({ invoke, registerView: vi.fn() }))

class PanelNode {
  children = []
  attributes = new Map()
  listeners = new Map()
  textContent = ''
  value = ''

  setAttribute(name, value) {
    this.attributes.set(name, value)
    if (name === 'value') {
      this.value = value
    }
  }

  getAttribute(name) {
    return this.attributes.get(name)
  }

  addEventListener(name, listener) {
    this.listeners.set(name, listener)
  }

  appendChild(child) {
    this.children.push(child)
  }

  replaceChildren(...children) {
    this.children = children
  }

  find(predicate) {
    if (predicate(this)) {
      return this
    }
    for (const child of this.children) {
      const found = child.find(predicate)
      if (found) {
        return found
      }
    }
    return null
  }

  querySelector() {
    return this.find((node) => node.attributes.has('data-workstream-status'))
  }

  async click() {
    await this.listeners.get('click')?.({ currentTarget: this })
  }
}

async function openPanel({ existing = false, homeWorkspaceId = 'folder:home' } = {}) {
  vi.resetModules()
  vi.useFakeTimers()
  const nodes = new Map(
    ['ws-title', 'ws-project', 'ws-status', 'ws-root', 'ws-refresh'].map((id) => [
      id,
      new PanelNode()
    ])
  )
  vi.stubGlobal('navigator', { language: 'en' })
  vi.stubGlobal('document', {
    getElementById: (id) => nodes.get(id),
    querySelectorAll: () => [],
    createElement: () => new PanelNode(),
    createTextNode: (text) => Object.assign(new PanelNode(), { textContent: text })
  })
  let workstream = {
    id: 'ws-panel',
    name: 'Panel workstream',
    status: 'active',
    homeWorkspaceId,
    orchestratorSessionId: null,
    lifecycleEpoch: 1,
    revision: 1,
    members: [],
    sessions: [],
    todos: [],
    rules: [],
    decisions: []
  }
  let created = existing
  invoke.mockReset().mockImplementation(async (command, input) => {
    if (command === 'panel.projects') {
      return { projects: [{ key: 'folder:p1', label: 'Project' }] }
    }
    if (command === 'panel.action') {
      created = true
      return { status: 'created', workstream }
    }
    if (input.view === 'detail') {
      return { workstream }
    }
    return { active: created ? [workstream] : [], archived: [] }
  })
  await import('../ui/workstreams.js')
  await vi.dynamicImportSettled()
  const root = nodes.get('ws-root')
  return {
    status: () => root.querySelector().textContent,
    refresh: () => nodes.get('ws-refresh').click(),
    update: (changes) => {
      workstream = { ...workstream, ...changes }
    },
    async create() {
      const name = root.find((node) => node.getAttribute('aria-label') === 'Workstream name')
      name.listeners.get('input')({ target: { value: 'Panel workstream' } })
      await root.find((node) => node.textContent === 'Create').click()
    }
  }
}

const detailReads = () =>
  invoke.mock.calls.filter(
    ([command, input]) => command === 'panel.read' && input.view === 'detail'
  ).length

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('does not poll existing workstreams without an orchestrator', async () => {
  const panel = await openPanel({ existing: true })
  expect(panel.status()).toBe('Active · No orchestrator session.')
  const reads = detailReads()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(detailReads() - reads).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds startup polling for a newly created workstream and keeps Refresh usable', async () => {
  const panel = await openPanel()
  await panel.create()
  expect(panel.status()).toContain('startup pending')
  const loadReads = detailReads()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(detailReads() - loadReads).toBeGreaterThan(0)
  expect(panel.status()).toContain("hasn't started. Refresh to check again.")
  expect(vi.getTimerCount()).toBe(0)
  const reads = detailReads()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(detailReads()).toBe(reads)
  panel.update({ orchestratorSessionId: 'session-started' })
  await panel.refresh()
  await vi.advanceTimersByTimeAsync(0)
  expect(detailReads() - reads).toBe(1)
  expect(panel.status()).toBe('Active · Orchestrator session started.')
  expect(vi.getTimerCount()).toBe(0)
})

it.each([
  { status: 'active', orchestratorSessionId: 'session-started' },
  { status: 'stopped', stopReason: 'Claude is turned off in Settings.' }
])('stops polling when startup settles: %j', async (outcome) => {
  const panel = await openPanel()
  await panel.create()
  const reads = detailReads()
  panel.update(outcome)
  await vi.advanceTimersByTimeAsync(1000)
  expect(detailReads() - reads).toBe(1)
  expect(panel.status()).toContain(outcome.stopReason || 'Orchestrator session started.')
  expect(vi.getTimerCount()).toBe(0)
})

it('does not expect an orchestrator without a home workspace', async () => {
  const panel = await openPanel({ homeWorkspaceId: null })
  await panel.create()
  expect(panel.status()).toBe('Active · No orchestrator session.')
  const reads = detailReads()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(detailReads() - reads).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
