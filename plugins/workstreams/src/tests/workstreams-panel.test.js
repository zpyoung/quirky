import { afterEach, expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@quirky/plugin-sdk/panel', () => ({ invoke, registerView: vi.fn() }))

class PanelNode {
  children = []
  attributes = new Map()
  listeners = new Map()
  textContent = ''
  value = ''
  parent = null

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
    child.parent = this
    this.children.push(child)
  }

  replaceChildren(...children) {
    this.children = []
    children.forEach((child) => this.appendChild(child))
  }

  replaceWith(node) {
    const index = this.parent?.children.indexOf(this) ?? -1
    if (index === -1) {
      throw new Error('Node is not attached')
    }
    node.parent = this.parent
    this.parent.children[index] = node
  }

  text() {
    return [this.textContent, ...this.children.map((child) => child.text())].join(' ')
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

  contains(node) {
    return Boolean(this.find((child) => child === node))
  }

  querySelectorAll() {
    const inputs = []
    this.find((node) => {
      if (node.tagName === 'input') {
        inputs.push(node)
      }
      return false
    })
    return inputs
  }

  focus() {
    document.activeElement = this
  }

  setSelectionRange(start, end) {
    this.selectionStart = start
    this.selectionEnd = end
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
  const tabs = ['active', 'decisions', 'archive'].map((tab) => {
    const node = new PanelNode()
    node.setAttribute('data-tab', tab)
    return node
  })
  vi.stubGlobal('navigator', { language: 'en' })
  vi.stubGlobal('document', {
    getElementById: (id) =>
      nodes.get(id) ?? nodes.get('ws-root').find((node) => node.getAttribute('id') === id),
    querySelectorAll: () => tabs,
    createElement: (tagName) => Object.assign(new PanelNode(), { tagName }),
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
  let progress = null
  let detailUpdate = {}
  let detailDelay = null
  const others = []
  let created = existing
  invoke.mockReset().mockImplementation(async (command, input) => {
    if (command === 'panel.projects') {
      return { projects: [{ key: 'folder:p1', label: 'Project' }] }
    }
    if (command === 'panel.action') {
      if (input.action === 'close.preview') {
        return { ok: true, preview: { previewId: 'preview', members: [] } }
      }
      created = true
      return { status: 'created', workstream }
    }
    if (input.view === 'detail') {
      const other = others.find((ws) => ws.id === input.workstreamId)
      if (other) {
        return { workstream: other, progress: null }
      }
      workstream = { ...workstream, ...detailUpdate }
      const result = { workstream, progress }
      const delay = detailDelay
      detailDelay = null
      if (delay) {
        await delay
      }
      return result
    }
    return {
      active: [...(created && workstream.status !== 'archived' ? [workstream] : []), ...others],
      archived: created && workstream.status === 'archived' ? [workstream] : []
    }
  })
  await import('../ui/workstreams.js')
  await vi.dynamicImportSettled()
  const root = nodes.get('ws-root')
  return {
    status: () => root.querySelector().textContent,
    text: () => root.text(),
    row: () => root.find((node) => node.getAttribute('id') === 'ws-current-ws-panel')?.text(),
    focusDraft: () => {
      const input = root.find((node) => node.getAttribute('aria-label') === 'Add a task…')
      input.value = 'Keep typing'
      input.listeners.get('input')({ target: input })
      input.focus()
      input.setSelectionRange(3, 5)
    },
    focusedDraft: () => ({
      value: document.activeElement?.value,
      start: document.activeElement?.selectionStart,
      end: document.activeElement?.selectionEnd
    }),
    fact: (label) => {
      const term = root.find((node) => node.tagName === 'dt' && node.textContent === label)
      return term?.parent.children[term.parent.children.indexOf(term) + 1].text()
    },
    detail: (changes) => {
      detailUpdate = changes
    },
    holdNextDetail: () => {
      let release
      detailDelay = new Promise((resolve) => {
        release = resolve
      })
      return () => release()
    },
    addWorkstream: (changes) => {
      others.push({ ...workstream, ...changes })
    },
    click: async (text) => {
      await root.find((node) => node.textContent === text).click()
      await vi.advanceTimersByTimeAsync(0)
    },
    tab: async (tab) => {
      await tabs.find((node) => node.getAttribute('data-tab') === tab).click()
      await vi.advanceTimersByTimeAsync(0)
    },
    progress: (value) => {
      progress = value
    },
    refresh: async () => {
      await nodes.get('ws-refresh').click()
      await vi.advanceTimersByTimeAsync(0)
    },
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

it('shows live cross-project workers and keeps reported intent separate from current status', async () => {
  const panel = await openPanel({ existing: true })
  panel.update({
    members: [
      {
        memberKey: 'service',
        label: 'Service',
        workspaceId: 'service-tree',
        hostId: 'local',
        isFolder: false
      }
    ]
  })
  panel.progress({
    checkedAt: Date.now(),
    currentStep: 'agents-working',
    members: [
      {
        memberKey: 'service',
        workspace: 'git',
        branch: 'ws/copy',
        review: {
          state: 'open',
          identity: { provider: 'github', repo: 'owner/service', number: 19 }
        }
      }
    ],
    sessions: [
      {
        sessionId: 'late-worker',
        memberKey: 'service',
        role: 'worker',
        agent: 'claude',
        state: 'active'
      }
    ]
  })
  await panel.refresh()
  expect(panel.text()).toContain('Agents are working')
  expect(panel.text()).toContain('Worker · claude · Active')
  expect(panel.text()).toContain('PR #19 · Open · owner/service')
  expect(panel.text()).not.toContain('No recorded agents')
  expect(panel.text()).not.toContain('No current step reported')

  panel.progress({ checkedAt: Date.now(), currentStep: 'review-open', members: [], sessions: [] })
  await panel.refresh()
  expect(panel.text()).toContain('PR / MR open for review')

  panel.update({ summary: { stand: 'Testing the copy button', updatedAt: Date.now() } })
  await panel.refresh()
  expect(panel.text()).toContain('Testing the copy button')
  expect(panel.fact('Current step')).toBe('PR / MR open for review')
  expect(panel.row()).toContain('Summary reported:')
})

it('stops presenting the ended coordinator’s old report as current work', async () => {
  const panel = await openPanel({ existing: true })
  const reportedAt = Date.parse('2026-12-22T22:10:29Z')
  panel.update({
    name: 'Bring today up to date',
    orchestratorSessionId: 'coordinator',
    summary: {
      stand:
        'Service PR #13 is open and green. The web worker is building the button and page age.',
      next: 'Web PR with green checks, then a browser trial of both branches.',
      updatedAt: reportedAt
    },
    members: [
      {
        memberKey: 'home',
        label: 'Home',
        isFolder: true,
        workspaceId: 'folder:home',
        hostId: 'local'
      },
      { memberKey: 'service', label: 'Service', workspaceId: 'service', hostId: 'local' },
      { memberKey: 'web', label: 'Web', workspaceId: 'web', hostId: 'local' }
    ],
    sessions: [
      {
        sessionId: 'coordinator',
        role: 'orchestrator',
        memberKey: 'home',
        agent: 'claude',
        stoppedAt: '2026-12-23T07:00:00Z'
      }
    ],
    todos: [
      { id: '1', state: 'done', text: 'Service implementation' },
      { id: '2', state: 'done', text: 'Service review' },
      { id: '3', state: 'in-progress', text: 'Build the web button' },
      { id: '4', state: 'open', text: 'Web review' },
      { id: '5', state: 'open', text: 'Merge' }
    ]
  })
  panel.progress({
    checkedAt: Date.now(),
    agentsIdle: true,
    currentStep: null,
    sessions: [{ sessionId: 'coordinator', state: 'ended' }],
    members: [
      { memberKey: 'home', workspace: 'folder', review: { state: 'not-applicable' } },
      {
        memberKey: 'service',
        workspace: 'git',
        review: {
          state: 'merged',
          identity: { provider: 'github', repo: 'owner/service', number: 13 }
        }
      },
      { memberKey: 'web', workspace: 'git', review: { state: 'unavailable' } }
    ]
  })
  await panel.refresh()
  expect(panel.fact('Current step')).toBe('No agent is working')
  expect(panel.status()).toBe('Active · No agent is working')
  expect(panel.row()).toContain(
    `No agent is working · Summary reported: ${new Date(reportedAt).toLocaleString()}`
  )
  expect(panel.text()).toContain('The web worker is building the button and page age.')
  expect(panel.text()).toContain('PR #13 · Merged · owner/service')
  expect(panel.text()).toContain('Orchestrator · claude · Ended')
  expect(panel.text()).toContain('Status unavailable. Refresh to retry.')
})

it('shows quiet home-only work without inventing completion or a report', async () => {
  const panel = await openPanel({ existing: true })
  panel.update({ name: 'Snooze a change', orchestratorSessionId: 'coordinator' })
  panel.progress({
    checkedAt: Date.now(),
    agentsIdle: true,
    currentStep: null,
    members: [],
    sessions: [{ sessionId: 'coordinator', state: 'idle' }]
  })
  await panel.refresh()
  expect(panel.fact('Current step')).toBe('No agent is working')
  expect(panel.row()).toContain('No agent is working · No report recorded')
  expect(panel.text()).toContain('Snooze a change')
  expect(panel.text()).not.toContain('No current step reported')
  panel.progress({
    checkedAt: Date.now(),
    agentsIdle: false,
    currentStep: null,
    members: [],
    sessions: [{ sessionId: 'coordinator', state: 'unavailable' }]
  })
  await panel.refresh()
  expect(panel.fact('Current step')).toBe('Status unavailable. Refresh to retry.')
  expect(panel.text()).not.toContain('No agent is working')
})

it.each(['review-open', 'decision-waiting'])(
  'keeps %s visible beside idle agent status',
  async (step) => {
    const panel = await openPanel({ existing: true })
    panel.progress({
      checkedAt: Date.now(),
      agentsIdle: true,
      currentStep: step,
      members: [],
      sessions: []
    })
    await panel.refresh()
    expect(panel.fact('Current step')).toBe(
      `No agent is working · ${step === 'review-open' ? 'PR / MR open for review' : 'Waiting for a decision'}`
    )
  }
)

it('refreshes task and liaison controls from the detail response', async () => {
  const panel = await openPanel({ existing: true })
  panel.update({ todos: [{ id: 'task', text: 'Merge', state: 'open' }], liaisonEnabled: false })
  panel.detail({
    revision: 2,
    todos: [{ id: 'task', text: 'Merge', state: 'done' }],
    liaisonEnabled: true
  })
  panel.focusDraft()
  await panel.refresh()
  expect(panel.focusedDraft()).toEqual({ value: 'Keep typing', start: 3, end: 5 })
  expect(panel.text()).toContain('[done] Merge')
  expect(panel.text()).not.toContain('[open] Merge')
  await panel.click('Reopen task')
  expect(invoke).toHaveBeenCalledWith(
    'panel.action',
    expect.objectContaining({
      action: 'todo.update',
      payload: { workstreamId: 'ws-panel', todoId: 'task', state: 'open' }
    })
  )
  await panel.click('Liaison enabled')
  expect(invoke).toHaveBeenCalledWith(
    'panel.action',
    expect.objectContaining({
      action: 'liaison.toggle',
      payload: { workstreamId: 'ws-panel', enabled: false }
    })
  )
})

it('moves detail-recognized completion out of Active and retains its final report in Archive', async () => {
  const panel = await openPanel({ existing: true })
  panel.detail({
    status: 'archived',
    summary: {
      stand: 'WRK2-8 is merged in both repos.',
      next: 'Pull both repos and restart the digest service to see it.',
      risks: 'Restart interrupts the running digest.',
      updatedAt: Date.now()
    },
    activity: [
      { summary: 'Completed: all tracked tasks are done.', payload: { completion: 'fingerprint' } }
    ]
  })
  await panel.refresh()
  expect(panel.row()).toBeUndefined()
  expect(panel.text()).toContain('Active (0)')
  await panel.tab('archive')
  expect(panel.text()).toContain('Completed: all tracked tasks are done.')
  expect(panel.text()).toContain('WRK2-8 is merged in both repos.')
  expect(panel.text()).toContain('Pull both repos and restart the digest service to see it.')
  expect(panel.text()).toContain('Restart interrupts the running digest.')
})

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

it('does not let an older detail response undo the startup poll result', async () => {
  const panel = await openPanel()
  const release = panel.holdNextDetail()
  const creation = panel.create()
  await vi.advanceTimersByTimeAsync(0)
  panel.detail({
    revision: 2,
    orchestratorSessionId: 'started',
    todos: [{ id: 'task', text: 'Merge', state: 'done' }]
  })
  await vi.advanceTimersByTimeAsync(1000)
  expect(panel.status()).toBe('Active · Orchestrator session started.')
  release()
  await creation
  expect(panel.status()).toBe('Active · Orchestrator session started.')
  expect(panel.text()).toContain('[done] Merge')
  expect(vi.getTimerCount()).toBe(0)
})

it('clears the old close preview when completion selects another workstream', async () => {
  const panel = await openPanel({ existing: true })
  panel.addWorkstream({ id: 'other', name: 'Other work' })
  await panel.refresh()
  await panel.click('Safe close preview')
  expect(panel.text()).toContain('Archive workstream')
  panel.detail({ status: 'archived' })
  await panel.refresh()
  expect(panel.text()).toContain('Other work')
  expect(panel.text()).not.toContain('Archive workstream')
})

it('moves completion discovered during startup polling out of Active', async () => {
  const panel = await openPanel()
  await panel.create()
  panel.detail({ status: 'archived' })
  await vi.advanceTimersByTimeAsync(1000)
  expect(panel.row()).toBeUndefined()
  expect(panel.text()).toContain('Active (0)')
  expect(vi.getTimerCount()).toBe(0)
  await panel.tab('archive')
  expect(panel.text()).toContain('Panel workstream (archived')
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
