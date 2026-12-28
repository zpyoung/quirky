import { afterEach, describe, expect, it, vi } from 'vitest'

const { invoke, openAgentSession, panelSlot, registerView, shownHandlers } = vi.hoisted(() => ({
  invoke: vi.fn(),
  openAgentSession: vi.fn(async function () {
    return true
  }),
  panelSlot: { handler: null },
  registerView: vi.fn(),
  shownHandlers: []
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke,
  openAgentSession,
  registerView,
  onPanelSlot: (handler) => {
    panelSlot.handler = handler
  },
  onPanelShown: (handler) => {
    shownHandlers.push(handler)
    return () => {}
  }
}))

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

async function openPanel({
  existing = false,
  homeWorkspaceId = 'folder:home',
  projects = [{ key: 'folder:p1', label: 'Project' }],
  activeByProject = null,
  targetDuringProjects = null,
  catalog = null,
  initialPipelineRun = null,
  canControlOption = true,
  createPipelineResult = undefined,
  controlResultOption = null
} = {}) {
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
  shownHandlers.length = 0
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
  const detailDelays = new Map()
  const otherProgress = new Map()
  const otherDetails = new Map()
  const others = []
  let created = existing
  let createDelay = null
  let overviewDelay = null
  let creates = 0
  let pipelineRun = initialPipelineRun
  let controlResult = controlResultOption
  let createCalls = 0
  openAgentSession.mockReset().mockResolvedValue(true)
  invoke.mockReset().mockImplementation(async (command, input) => {
    if (command === 'panel.projects') {
      if (targetDuringProjects) {
        panelSlot.handler(targetDuringProjects)
      }
      return { projects }
    }
    if (input.view === 'resources') {
      return { ok: false, code: 'unavailable' }
    }
    if (activeByProject && command === 'panel.read') {
      const active = activeByProject[input.projectKey] ?? []
      return input.view === 'detail'
        ? { workstream: active.find((ws) => ws.id === input.workstreamId), progress: null }
        : { active, archived: [] }
    }
    if (command === 'panel.action') {
      if (input.action === 'close.preview') {
        return { ok: true, preview: { previewId: 'preview', members: [] } }
      }
      if (input.action === 'pipeline.control') {
        if (controlResult) {
          if (typeof controlResult === 'function') {
            return controlResult(input)
          }
          return controlResult
        }
        return { ok: true }
      }
      if (input.action === 'workstream.create') {
        createCalls += 1
      }
      creates += 1
      const delay = createDelay
      createDelay = null
      if (delay) {
        await delay
      }
      created = true
      return { status: 'created', workstream, pipeline: createPipelineResult }
    }
    if (input.view === 'detail') {
      const other = others.find((ws) => ws.id === input.workstreamId)
      if (other) {
        const result = {
          workstream: { ...other, ...otherDetails.get(other.id) },
          progress: otherProgress.get(other.id) ?? null
        }
        const delay = detailDelays.get(other.id)
        detailDelays.delete(other.id)
        if (delay) {
          await delay
        }
        return result
      }
      workstream = { ...workstream, ...detailUpdate }
      const result = {
        workstream,
        progress,
        pipeline: { available: Boolean(catalog), run: pipelineRun },
        canControl: canControlOption
      }
      const delay = detailDelays.get(workstream.id)
      detailDelays.delete(workstream.id)
      if (delay) {
        await delay
      }
      return result
    }
    const overview = {
      active: [...(created && workstream.status !== 'archived' ? [workstream] : []), ...others],
      archived: created && workstream.status === 'archived' ? [workstream] : []
    }
    overview.pipelineCatalog = catalog
      ? { available: true, definitions: catalog }
      : { available: false, definitions: [] }
    overview.canControl = canControlOption
    const delay = overviewDelay
    overviewDelay = null
    if (delay) {
      await delay
    }
    return overview
  })
  await import('../ui/workstreams.js')
  await vi.dynamicImportSettled()
  const root = nodes.get('ws-root')
  return {
    project: () => nodes.get('ws-project').value,
    pickProject: async (key) => {
      nodes.get('ws-project').value = key
      nodes.get('ws-project').listeners.get('change')()
      await vi.advanceTimersByTimeAsync(0)
    },
    openFromSlot: async (target) => {
      panelSlot.handler(target)
      await vi.advanceTimersByTimeAsync(0)
    },
    restoreView: async (saved) => {
      registerView.mock.calls.at(-1)[2](saved)
      await vi.advanceTimersByTimeAsync(0)
    },
    status: () => root.querySelector().textContent,
    text: () => root.text(),
    actionError: () => root.find((node) => node.getAttribute('role') === 'alert')?.text(),
    button: (text) => root.find((node) => node.tagName === 'button' && node.textContent === text),
    row: (id = 'ws-panel') =>
      root.find((node) => node.getAttribute('id') === `ws-current-${id}`)?.text(),
    selected: () => root.find((node) => node.getAttribute('aria-pressed') === 'true')?.text(),
    select: async (id) => {
      await root.find((node) => node.getAttribute('id') === `ws-current-${id}`).parent.click()
      await vi.advanceTimersByTimeAsync(0)
    },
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
    holdNextDetail: (id = 'ws-panel') => {
      let release
      detailDelays.set(
        id,
        new Promise((resolve) => {
          release = resolve
        })
      )
      return () => release()
    },
    addWorkstream: (changes, live = null) => {
      others.push({ ...workstream, ...changes })
      otherProgress.set(changes.id, live)
    },
    detailFor: (id, changes) => {
      otherDetails.set(id, changes)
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
    holdNextCreate: () => {
      let release
      createDelay = new Promise((resolve) => {
        release = resolve
      })
      return () => release()
    },
    holdNextOverview: () => {
      let release
      overviewDelay = new Promise((resolve) => {
        release = resolve
      })
      return () => release()
    },
    creates: () => creates,
    createCalls: function () {
      return createCalls
    },
    setPipelineRun: function (value) {
      pipelineRun = value
    },
    setControlResult: function (value) {
      controlResult = value
    },
    setOpenSession: function (value) {
      openAgentSession.mockResolvedValue(value)
    },
    openSessionCalls: function () {
      return openAgentSession.mock.calls
    },
    selectByLabel: async function (label, value) {
      const node = root.find(function (item) {
        return item.tagName === 'select' && item.getAttribute('aria-label') === label
      })
      node.value = value
      node.listeners.get('change')({ target: node })
      await vi.advanceTimersByTimeAsync(0)
    },
    selectValue: function (label) {
      const node = root.find(function (item) {
        return item.tagName === 'select' && item.getAttribute('aria-label') === label
      })
      return node ? node.value : null
    },
    typeByLabel: function (label, value) {
      const node = root.find(function (item) {
        return item.getAttribute('aria-label') === label
      })
      node.value = value
      node.listeners.get('input')({ target: node })
    },
    showTabAgain: async () => {
      shownHandlers.forEach((handler) => handler())
      await vi.advanceTimersByTimeAsync(0)
    },
    statusLine: () => nodes.get('ws-status').textContent,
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

describe('opening from a Needs you question', () => {
  // the project picker and workstreams of the person's own round, WRK2-12 listed first
  const projects = [
    'workday-digest-service',
    'workday-digest-web',
    'workday-group-chat',
    'workday-pando',
    'workday-runewright',
    'workday-shopscout'
  ].map((name) => ({ key: `project:${name}`, label: name }))
  const decisionId = 'dec_3f9a1c2b7e'
  const workstream = (id, name, decisions = []) => ({
    id,
    name,
    status: 'active',
    homeWorkspaceId: 'folder:home',
    orchestratorSessionId: null,
    lifecycleEpoch: 1,
    revision: 1,
    members: [],
    sessions: [],
    todos: [],
    rules: [],
    decisions
  })
  const activeByProject = {
    'project:workday-digest-service': [
      workstream(
        'ws-wrk2-12',
        'WRK2-12: Search finds day notes and change notes, and says which matched'
      ),
      workstream('ws-wrk2-11', 'WRK2-11: Compare this week with last week on the week page', [
        {
          id: decisionId,
          state: 'pending',
          question: 'What should the week page compare with last week?',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' }
          ]
        }
      ]),
      workstream('ws-wrk2-10', 'WRK2-10: Write a line about my day at the top of the digest')
    ],
    'project:workday-group-chat': [workstream('ws-chat', 'Group chat threads')]
  }
  const target = {
    slotId: 'quirky:approval',
    projectKey: 'project:workday-digest-service',
    resourceId: decisionId
  }

  it('selects the workstream that asked, in a new tab', async () => {
    const panel = await openPanel({ projects, activeByProject, targetDuringProjects: target })

    expect(panel.project()).toBe('project:workday-digest-service')
    expect(panel.selected()).toContain('WRK2-11')
  })

  it('selects the workstream of a question asked again after a reopen', async () => {
    const panel = await openPanel({
      projects,
      activeByProject,
      targetDuringProjects: { ...target, resourceId: `${decisionId}:g2` }
    })

    expect(panel.selected()).toContain('WRK2-11')
  })

  it('switches a tab already showing another project', async () => {
    const panel = await openPanel({ projects, activeByProject })
    await panel.pickProject('project:workday-group-chat')
    expect(panel.selected()).toContain('Group chat threads')

    await panel.openFromSlot(target)

    expect(panel.project()).toBe('project:workday-digest-service')
    expect(panel.selected()).toContain('WRK2-11')
  })

  it('keeps what the tab shows when it is opened from a workspace menu', async () => {
    const panel = await openPanel({ projects, activeByProject })
    await panel.select('ws-wrk2-10')
    expect(panel.selected()).toContain('WRK2-10')

    await panel.openFromSlot({
      slotId: 'workstreams-workspace',
      projectKey: 'project:workday-group-chat',
      workspaceKey: 'worktree:group-chat::/workspaces/threads'
    })

    expect(panel.project()).toBe('project:workday-digest-service')
    expect(panel.selected()).toContain('WRK2-10')
  })

  it('keeps the target when the tab restores its older view afterwards', async () => {
    const panel = await openPanel({ projects, activeByProject, targetDuringProjects: target })

    await panel.restoreView({ projectKey: 'project:workday-group-chat', selectedId: 'ws-chat' })

    expect(panel.project()).toBe('project:workday-digest-service')
    expect(panel.selected()).toContain('WRK2-11')
  })

  it('opens as usual when the project is not granted to Workstreams', async () => {
    const panel = await openPanel({
      projects,
      activeByProject,
      targetDuringProjects: { ...target, projectKey: 'project:not-granted' }
    })

    expect(panel.project()).toBe('project:workday-digest-service')
    expect(panel.selected()).toContain('WRK2-12')
  })
})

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

it('works Next out from the tasks once they changed after the last report', async () => {
  const panel = await openPanel({ existing: true })
  const reportedAt = Date.parse('2026-12-23T17:56:53Z')
  const pickedAt = Date.parse('2026-12-23T18:02:00Z')
  const reviewAt = Date.parse('2026-12-23T18:25:00Z')
  panel.update({
    name: 'Labels on changes',
    orchestratorSessionId: 'coordinator',
    summary: {
      stand:
        'Feature pipeline refused to start (no run created). Tasks recorded and both worktrees registered; no code written.',
      next: 'Owner picks how to build: without the pipeline, as two one-off Feature runs, or hold.',
      updatedAt: reportedAt
    },
    decisions: [
      {
        id: 'd1',
        state: 'settled',
        question: 'How should the labels feature be built?',
        requestedAt: reportedAt - 1000,
        answeredAt: pickedAt
      }
    ],
    todos: [
      {
        id: '1',
        state: 'done',
        text: 'Feature pipeline would not start; owner chose to build without it',
        updatedAt: pickedAt
      },
      {
        id: '2',
        state: 'done',
        text: 'Service: store labels and filter by one label, with contract and tests',
        updatedAt: reviewAt
      },
      {
        id: '3',
        state: 'done',
        text: 'Web: add/edit a label on a change and show only one label',
        updatedAt: reviewAt
      },
      {
        id: '4',
        state: 'in-progress',
        text: 'Another agent reviews the service PR',
        updatedAt: reviewAt
      },
      {
        id: '5',
        state: 'in-progress',
        text: 'Another agent reviews the web PR',
        updatedAt: reviewAt
      },
      {
        id: '6',
        state: 'open',
        text: 'Merge service PR after mac checks are green and review passed',
        updatedAt: reportedAt
      }
    ]
  })
  await panel.refresh()
  expect(panel.fact('Next')).toBe('Another agent reviews the service PR')
  expect(panel.text()).toContain(`Summary reported: ${new Date(reportedAt).toLocaleString()}`)
})

it('shows a decision waiting as Next when it was asked after the last report', async () => {
  const panel = await openPanel({ existing: true })
  const reportedAt = Date.parse('2026-12-23T17:50:00Z')
  panel.update({
    summary: {
      stand: 'Tasks recorded and both worktrees registered; no code written.',
      next: 'Run the Feature pipeline on both halves.',
      updatedAt: reportedAt
    },
    decisions: [
      {
        id: 'd1',
        state: 'waiting-on-you',
        question:
          'Owner picks how to build: without the pipeline, as two one-off Feature runs, or hold.',
        requestedAt: reportedAt + 60_000,
        answeredAt: null
      }
    ],
    todos: [
      {
        id: '1',
        state: 'open',
        text: 'Service: store labels and filter by one label, with contract and tests',
        updatedAt: reportedAt
      }
    ]
  })
  await panel.refresh()
  expect(panel.fact('Next')).toBe(
    'Waiting on you: Owner picks how to build: without the pipeline, as two one-off Feature runs, or hold.'
  )
})

it('says a saved question has not been sent to the owner, and why', async () => {
  const panel = await openPanel({ existing: true })
  panel.update({
    decisions: [
      {
        id: 'd1',
        state: 'waiting-on-you',
        question: 'Ship it?',
        approvalId: null,
        submitOperationId: 'request:approval',
        unsentReason: 'refused',
        requestedAt: 1,
        answeredAt: null
      }
    ]
  })
  await panel.refresh()
  expect(panel.fact('Next')).toBe('Not sent to you yet (the host refused it): Ship it?')
  await panel.tab('decisions')
  expect(panel.text()).toContain('[Not sent to you yet (the host refused it)] ')
})

it('keeps the reported Next while nothing changed after the report', async () => {
  const panel = await openPanel({ existing: true })
  const reportedAt = Date.parse('2026-12-23T18:30:00Z')
  panel.update({
    summary: {
      stand: 'PRs #30 and #33 are open.',
      next: 'Merge service PR after mac checks are green and review passed',
      updatedAt: reportedAt
    },
    todos: [
      {
        id: '4',
        state: 'in-progress',
        text: 'Another agent reviews the service PR',
        updatedAt: reportedAt - 60_000
      }
    ]
  })
  await panel.refresh()
  expect(panel.fact('Next')).toBe('Merge service PR after mac checks are green and review passed')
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

it('says the coordinator is starting instead of an unavailable status', async () => {
  const panel = await openPanel({ existing: true })
  panel.update({ name: 'Checkout Cutover', orchestratorSessionId: null })
  panel.progress({
    checkedAt: Date.now(),
    agentsIdle: false,
    currentStep: 'coordinator-starting',
    members: [],
    sessions: []
  })
  await panel.refresh()
  expect(panel.fact('Current step')).toBe('Agent is starting')
  expect(panel.row()).toContain('Agent is starting · No report recorded')
  expect(panel.text()).not.toContain('Status unavailable. Refresh to retry.')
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
  panel.update({
    todos: [{ id: 'task', text: 'Merge', state: 'open' }],
    liaisonEnabled: false,
    liaisonSessionId: null
  })
  panel.detail({
    revision: 2,
    todos: [{ id: 'task', text: 'Merge', state: 'done' }],
    liaisonEnabled: true,
    liaisonSessionId: 'liaison'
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

it('starts the liaison once when its button is clicked again before the agent is up', async () => {
  const panel = await openPanel({ existing: true })
  const original = invoke.getMockImplementation()
  const pending = Promise.withResolvers()
  invoke.mockImplementation(async (command, input) => {
    if (command === 'panel.action' && input.action === 'liaison.toggle') {
      await pending.promise
      panel.update({ liaisonEnabled: true, liaisonSessionId: 'liaison' })
      return { ok: true }
    }
    return original(command, input)
  })
  const button = panel.button('Liaison disabled')
  const starting = button.click()
  const secondClick = button.click()
  expect(panel.button('Liaison disabled').getAttribute('disabled')).toBe('')
  pending.resolve()
  await Promise.all([starting, secondClick])
  expect(
    invoke.mock.calls.filter(
      ([command, input]) => command === 'panel.action' && input.action === 'liaison.toggle'
    )
  ).toHaveLength(1)
  expect(panel.button('Liaison enabled').getAttribute('disabled')).toBeUndefined()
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

it('checks every row without selecting it and archives completed background work without losing the selected preview', async () => {
  const panel = await openPanel({ existing: true })
  const reportedAt = Date.parse('2026-12-22T22:10:29Z')
  const quiet = {
    checkedAt: Date.now(),
    agentsIdle: true,
    currentStep: null,
    members: [],
    sessions: [{ sessionId: 'coordinator', state: 'ended' }]
  }
  panel.addWorkstream(
    {
      id: 'bring',
      name: 'Bring today up to date',
      summary: {
        stand: 'The web worker is building the button.',
        next: 'Merge when green.',
        updatedAt: reportedAt
      },
      todos: [{ id: 'build', state: 'in-progress', text: 'Build the button' }]
    },
    quiet
  )
  panel.addWorkstream({ id: 'snooze', name: 'Snooze a change' }, quiet)
  panel.addWorkstream({ id: 'days', name: 'Days waiting for me' }, quiet)
  panel.addWorkstream({ id: 'unknown', name: 'Unreachable work' })
  panel.detailFor('days', {
    status: 'archived',
    summary: {
      stand: 'Merged in both repos.',
      next: 'Restart the service.',
      updatedAt: Date.now()
    }
  })
  await panel.click('Safe close preview')
  await panel.refresh()
  expect(panel.row('bring')).toContain(
    `No agent is working · Summary reported: ${new Date(reportedAt).toLocaleString()}`
  )
  expect(panel.row('snooze')).toBe('No agent is working · No report recorded')
  expect(panel.row('unknown')).toContain('Status unavailable. Refresh to retry.')
  expect(panel.row('days')).toBeUndefined()
  expect(panel.text()).toContain('Active (4)')
  expect(panel.selected()).toContain('Panel workstream')
  expect(panel.text()).toContain('Archive workstream')
  await panel.select('bring')
  expect(panel.fact('Current step')).toBe('No agent is working')
  expect(panel.text()).toContain('[in-progress] Build the button')
})

it('labels an unselected row with a missing worker as quiet beside its dated report', async () => {
  const panel = await openPanel({ existing: true })
  const reportedAt = Date.parse('2026-12-23T12:46:10Z')
  panel.addWorkstream(
    {
      id: 'closed-workers',
      name: 'Search day and change notes',
      summary: {
        stand: 'Done. Service PR #22 and web PR #24 are merged.',
        updatedAt: reportedAt
      },
      sessions: [
        { sessionId: 'coordinator', role: 'orchestrator', agent: 'claude', memberKey: 'home' },
        { sessionId: 'worker', role: 'worker', agent: 'claude', memberKey: 'service' }
      ]
    },
    {
      checkedAt: Date.now(),
      agentsIdle: true,
      currentStep: null,
      members: [],
      sessions: [
        { sessionId: 'coordinator', state: 'idle' },
        { sessionId: 'worker', state: 'missing' }
      ]
    }
  )
  await panel.refresh()
  expect(panel.selected()).toContain('Panel workstream')
  expect(panel.row('closed-workers')).toBe(
    `No agent is working · Summary reported: ${new Date(reportedAt).toLocaleString()} · Done. Service PR #22 and web PR #24 are merged.`
  )
  expect(panel.row('closed-workers')).not.toContain('Status unavailable')
})

it('does not wait for selected live checks before updating the other rows', async () => {
  const panel = await openPanel({ existing: true })
  panel.addWorkstream(
    { id: 'quiet', name: 'Quiet work' },
    { checkedAt: Date.now(), agentsIdle: true, currentStep: null, members: [], sessions: [] }
  )
  const release = panel.holdNextDetail()
  await panel.refresh()
  expect(panel.fact('Current step')).toBe('Checking live status…')
  expect(panel.row('quiet')).toBe('No agent is working · No report recorded')
  release()
  await vi.advanceTimersByTimeAsync(0)
})

it('ignores old background completion after a newer Refresh', async () => {
  const panel = await openPanel({ existing: true })
  panel.addWorkstream({ id: 'other', name: 'Other work' })
  panel.detailFor('other', { status: 'archived' })
  const release = panel.holdNextDetail('other')
  await panel.refresh()
  panel.detailFor('other', {
    revision: 3,
    status: 'active',
    summary: { stand: 'Owner reopened the work.', updatedAt: Date.now() }
  })
  await panel.refresh()
  expect(panel.row('other')).toContain('Owner reopened the work.')
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(panel.row('other')).toContain('Owner reopened the work.')
  expect(panel.text()).toContain('Active (2)')
})

it('does not overwrite newer details after selecting and leaving a background row', async () => {
  const panel = await openPanel({ existing: true })
  panel.addWorkstream({ id: 'other', name: 'Other work' })
  const release = panel.holdNextDetail('other')
  await panel.refresh()
  panel.detailFor('other', {
    revision: 2,
    summary: { stand: 'A fresh report.', updatedAt: Date.now() }
  })
  await panel.select('other')
  expect(panel.row('other')).toContain('A fresh report.')
  await panel.select('ws-panel')
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(panel.selected()).toContain('Panel workstream')
  expect(panel.row('other')).toContain('A fresh report.')
})

it('updates the former selection when its live read finishes after switching rows', async () => {
  const panel = await openPanel({ existing: true })
  panel.addWorkstream({ id: 'other', name: 'Other work' })
  panel.progress({
    checkedAt: Date.now(),
    agentsIdle: true,
    currentStep: null,
    members: [],
    sessions: []
  })
  const release = panel.holdNextDetail()
  await panel.refresh()
  await panel.select('other')
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(panel.selected()).toContain('Other work')
  expect(panel.row()).toBe('No agent is working · No report recorded')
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

it('keeps a startup poll result for a row deselected while the poll was in flight', async () => {
  const panel = await openPanel()
  await panel.create()
  panel.addWorkstream({ id: 'other', name: 'Other work' })
  await panel.refresh()
  panel.detail({
    revision: 2,
    orchestratorSessionId: 'started',
    summary: { stand: 'Startup finished.', updatedAt: Date.now() }
  })
  const release = panel.holdNextDetail()
  await vi.advanceTimersByTimeAsync(1000)
  await panel.select('other')
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(panel.selected()).toContain('Other work')
  expect(panel.row()).toContain('Startup finished.')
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

it('restarts a stopped job from its detail without submitting twice', async () => {
  const panel = await openPanel({ existing: true })
  panel.update({ status: 'stopped', stopReason: 'The agent did not receive its brief.' })
  await panel.refresh()
  expect(panel.button('Restart agent')).toBeTruthy()
  const original = invoke.getMockImplementation()
  const pending = Promise.withResolvers()
  invoke.mockImplementation(async (command, input) => {
    if (command === 'panel.action' && input.action === 'workstream.restart') {
      await pending.promise
      panel.update({ status: 'active', orchestratorSessionId: 'replacement', stopReason: null })
      return { ok: true, sessionId: 'replacement' }
    }
    return original(command, input)
  })
  const button = panel.button('Restart agent')
  const restarting = button.click()
  expect(panel.button('Restart agent').getAttribute('disabled')).toBe('')
  await button.click()
  pending.resolve()
  await restarting
  expect(
    invoke.mock.calls.filter(
      ([command, input]) => command === 'panel.action' && input.action === 'workstream.restart'
    )
  ).toEqual([
    [
      'panel.action',
      {
        projectKey: 'folder:p1',
        action: 'workstream.restart',
        payload: { workstreamId: 'ws-panel', expectedRevision: 1 }
      }
    ]
  ])
  expect(panel.button('Restart agent')).toBeNull()
  expect(panel.status()).toContain('Active')
})

it.each(['ended', 'missing', 'active', 'idle', 'waiting', 'unavailable', 'not-granted'])(
  'offers Restart for reopened WRK2-9 only with a confirmed absent coordinator: %s',
  async (state) => {
    const panel = await openPanel({ existing: true })
    panel.update({
      name: "WRK2-9: Show which days I haven't read yet",
      status: 'active',
      orchestratorSessionId: 'old',
      sessions: [{ sessionId: 'old', role: 'orchestrator', agent: 'claude', stoppedAt: null }]
    })
    panel.progress({
      checkedAt: Date.now(),
      agentsIdle: true,
      members: [],
      sessions: [{ sessionId: 'old', state }]
    })
    await panel.refresh()
    expect(panel.text()).toContain("WRK2-9: Show which days I haven't read yet")
    expect(Boolean(panel.button('Restart agent'))).toBe(state === 'ended' || state === 'missing')
  }
)

it('offers Restart after manual Reopen clears the old coordinator identity', async () => {
  const panel = await openPanel({ existing: true })
  panel.update({
    name: "WRK2-9: Show which days I haven't read yet",
    orchestratorSessionId: null,
    lifecycleEpoch: 2
  })
  panel.progress({ checkedAt: Date.now(), agentsIdle: true, members: [], sessions: [] })
  await panel.refresh()
  expect(panel.button('Restart agent')).toBeTruthy()
})

it('does not offer Restart for a first coordinator created elsewhere or after panel reload', async () => {
  const panel = await openPanel({ existing: true })
  panel.progress({ checkedAt: Date.now(), agentsIdle: true, members: [], sessions: [] })
  await panel.refresh()
  expect(panel.button('Restart agent')).toBeNull()
})

it('does not offer Restart for a remote owner and gives an archive-and-create recovery path', async () => {
  const panel = await openPanel({ existing: true })
  panel.update({
    ownerHostId: 'remote-host',
    lifecycleEpoch: 2,
    sessions: [
      { sessionId: 'old', role: 'orchestrator', agent: 'claude', stoppedAt: '2026-12-24T00:00:00Z' }
    ]
  })
  panel.progress({
    checkedAt: Date.now(),
    agentsIdle: true,
    members: [],
    sessions: [{ sessionId: 'old', state: 'ended' }]
  })
  await panel.refresh()
  expect(panel.button('Restart agent')).toBeNull()
  expect(panel.text()).toContain('open Workstreams on its owning host')
  expect(panel.text()).toContain('create a new workstream with the saved brief')
})

it('keeps restart and close failures visible and places close confirmation before the long brief', async () => {
  const panel = await openPanel({ existing: true })
  panel.update({
    status: 'stopped',
    stopReason: 'Initial job was not delivered.',
    goal: 'A very long brief'
  })
  await panel.refresh()
  const original = invoke.getMockImplementation()
  invoke.mockImplementation(async (command, input) => {
    if (command === 'panel.action' && input.action === 'workstream.restart') {
      panel.update({ revision: 2 })
      return { ok: false, reason: 'The old agent is still running.' }
    }
    if (command === 'panel.action' && input.action === 'close.commit') {
      return { status: 'refused', reason: 'A pipeline is still running.' }
    }
    return original(command, input)
  })
  await panel.click('Restart agent')
  expect(panel.actionError()).toBe('The old agent is still running.')
  await panel.click('Restart agent')
  expect(
    invoke.mock.calls.findLast(
      ([command, input]) => command === 'panel.action' && input.action === 'workstream.restart'
    )[1].payload.expectedRevision
  ).toBe(2)
  await panel.click('Safe close preview')
  expect(panel.text().indexOf('Archive workstream')).toBeLessThan(
    panel.text().indexOf('A very long brief')
  )
  await panel.click('Archive workstream')
  expect(panel.actionError()).toBe('A pipeline is still running.')
  expect(panel.button('Archive workstream')).toBeTruthy()
  invoke.mockImplementation(async (command, input) => {
    if (command === 'panel.action') {
      throw new Error('Host disconnected')
    }
    return original(command, input)
  })
  await panel.click('Safe close preview')
  expect(panel.actionError()).toBe('Host disconnected')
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

it('brings a Workstreams tab left open up to date when it is shown again', async () => {
  // the owner's words: "It showed three workstreams, last checked at 08:13, although it was
  // 08:38 and I'd started a fourth. Refresh fixed it."
  const panel = await openPanel({ existing: true })
  const earlier = Date.parse('2026-12-23T08:13:26')
  const later = Date.parse('2026-12-23T08:39:00')
  panel.update({ name: 'Snooze a change' })
  panel.addWorkstream({
    id: 'today',
    name: 'Bring today up to date',
    summary: {
      stand:
        'Service PR #13 is open and green. The web worker is building the button and page age.',
      updatedAt: earlier
    }
  })
  panel.addWorkstream({
    id: 'notes',
    name: 'Notes on changes',
    summary: {
      stand:
        'Both PRs are open and green: workday-digest-service #12 and workday-digest-web #12. Notes show in full, as the user chose.',
      updatedAt: earlier
    }
  })
  panel.progress({ checkedAt: earlier, members: [], sessions: [] })
  await panel.refresh()
  expect(panel.text()).toContain('Active (3)')
  expect(panel.text()).toContain(`Checked: ${new Date(earlier).toLocaleString()}`)
  panel.focusDraft()
  await panel.click('Safe close preview')

  panel.addWorkstream({
    id: 'days',
    name: 'Days waiting for me',
    summary: {
      stand:
        'Two implementers running, one per repo (worktrees days-waiting-service and days-waiting-web).',
      updatedAt: Date.parse('2026-12-23T08:33:05')
    }
  })
  panel.progress({ checkedAt: later, members: [], sessions: [] })
  const release = panel.holdNextDetail()
  await panel.showTabAgain()

  expect(panel.text()).toContain('Active (4)')
  expect(panel.text()).toContain('Days waiting for me')
  expect(panel.statusLine()).toBe('4 active · 0 archived')
  expect(panel.text()).toContain(`Checked: ${new Date(earlier).toLocaleString()}`)
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(panel.text()).toContain(`Checked: ${new Date(later).toLocaleString()}`)
  expect(panel.selected()).toContain('Snooze a change')
  expect(panel.text()).toContain('Archive workstream')
  expect(panel.focusedDraft()).toEqual({ value: 'Keep typing', start: 3, end: 5 })
})

it.each([
  ['the tab is shown again while Create is running', false],
  ['Create starts while a shown-again read is still out', true]
])('keeps Create disabled when %s', async (_case, readFirst) => {
  const panel = await openPanel({ existing: true })
  panel.update({ name: 'Snooze a change' })
  let releaseRead = () => {}
  if (readFirst) {
    releaseRead = panel.holdNextOverview()
    await panel.showTabAgain()
  }
  const releaseCreate = panel.holdNextCreate()
  const creation = panel.create()
  await vi.advanceTimersByTimeAsync(0)
  if (!readFirst) {
    await panel.showTabAgain()
  }
  releaseRead()
  await vi.advanceTimersByTimeAsync(0)

  expect(panel.button('Create').disabled).toBe(true)
  releaseCreate()
  await creation
  await vi.advanceTimersByTimeAsync(0)
  expect(panel.creates()).toBe(1)
  expect(panel.button('Create').disabled).toBeFalsy()
})

const PIPELINE_CATALOG = [
  {
    id: 'feature',
    name: 'Feature',
    defaultFor: ['task'],
    stages: [
      { id: 'build', name: 'Build', inputs: [] },
      { id: 'review', name: 'Review', inputs: [{ stageId: 'build', output: 'code' }] }
    ]
  },
  {
    id: 'fix',
    name: 'Fix',
    defaultFor: ['bug'],
    stages: [
      { id: 'triage', name: 'Triage', inputs: [] },
      { id: 'ship', name: 'Ship', inputs: [{ stageId: 'triage', output: 'plan' }] }
    ]
  }
]

const PIPELINE_RUN = {
  runId: 'run1',
  pipelineId: 'feature',
  pipelineName: 'Feature',
  status: 'running',
  revision: 3,
  currentStageId: 'review',
  stages: [
    {
      id: 'build',
      name: 'Build',
      status: 'passed',
      gate: 'tests',
      round: 1,
      attempts: 1,
      handoffNote: 'Build handoff text',
      sessions: [{ sessionId: 's-build', role: 'work', endedAt: '2026-01-01T00:00:00Z' }],
      interactive: false,
      outputs: { code: 'src/x.js' },
      pendingDecisions: [],
      checks: ['tests: pass']
    },
    {
      id: 'review',
      name: 'Review',
      status: 'running',
      gate: 'approval',
      round: 2,
      attempts: 3,
      handoffNote: null,
      sessions: [{ sessionId: 's-review', role: 'work', endedAt: null }],
      interactive: true,
      outputs: {},
      pendingDecisions: ['Approve review?'],
      checks: []
    },
    {
      id: 'merge',
      name: 'Merge',
      status: 'pending',
      gate: 'approval',
      round: 0,
      attempts: 0,
      handoffNote: null,
      sessions: [],
      interactive: false,
      outputs: {},
      pendingDecisions: [],
      checks: []
    }
  ]
}

function pipelineControlCalls() {
  return invoke.mock.calls.filter(function (call) {
    return call[1] ? call[1].action === 'pipeline.control' : false
  })
}

it('offers an optional pipeline at creation and sends a stable operation id', async function () {
  const panel = await openPanel({ catalog: PIPELINE_CATALOG })
  expect(panel.selectValue('Pipeline for new workstream')).toBe('__none__')
  expect(panel.text()).toContain('No pipeline. The orchestrator works as it does today.')
  await panel.selectByLabel('Pipeline for new workstream', 'feature')
  expect(panel.text()).toContain('Build → Review')
  await panel.create()
  const createCall = invoke.mock.calls.find(function (call) {
    return call[1] ? call[1].action === 'workstream.create' : false
  })
  expect(createCall[1].payload.pipelineId).toBe('feature')
  expect(typeof createCall[1].payload.operationId).toBe('string')
  expect(createCall[1].payload.operationId.length).toBeGreaterThan(0)
  expect(typeof createCall[1].payload.pipelineOperationId).toBe('string')
  expect(panel.createCalls()).toBe(1)
})

it('does not create a second workstream when applying the chosen pipeline fails', async function () {
  const panel = await openPanel({
    catalog: PIPELINE_CATALOG,
    createPipelineResult: { ok: false, message: 'Gate host refused the pipeline.' }
  })
  await panel.selectByLabel('Pipeline for new workstream', 'feature')
  await panel.create()
  expect(panel.createCalls()).toBe(1)
  expect(panel.text()).toContain('Gate host refused the pipeline.')
  await panel.click('Apply pipeline')
  expect(panel.createCalls()).toBe(1)
  expect(pipelineControlCalls()).toHaveLength(1)
  expect(pipelineControlCalls()[0][1].payload.controlAction).toBe('apply')
  expect(pipelineControlCalls()[0][1].payload.pipelineId).toBe('feature')
})

it('shows the current stage, summary and an expandable handoff note', async function () {
  const panel = await openPanel({
    existing: true,
    catalog: PIPELINE_CATALOG,
    initialPipelineRun: PIPELINE_RUN
  })
  expect(panel.text()).toContain('Pipeline · Feature')
  expect(panel.text()).toContain('Stage 2 of 3')
  expect(panel.text()).toContain('1 passed')
  expect(panel.text()).toContain('Approve review?')
  expect(panel.text()).toContain('tests: pass')
  expect(panel.text()).not.toContain('Build handoff text')
  await panel.click('Show handoff note')
  expect(panel.text()).toContain('Build handoff text')
  expect(panel.row()).toContain('Pipeline: Review')
})

it('opens the interactive worker from a real click and explains when it cannot', async function () {
  const panel = await openPanel({
    existing: true,
    catalog: PIPELINE_CATALOG,
    initialPipelineRun: PIPELINE_RUN
  })
  await panel.click('Open interactive worker')
  expect(panel.openSessionCalls()).toEqual([[{ projectKey: 'folder:p1', sessionId: 's-review' }]])
  panel.setOpenSession(false)
  await panel.click('Open interactive worker')
  expect(panel.text()).toContain('s-review')
  expect(panel.text()).toContain('switch to that workspace tab')
})

it('advances the interactive stage with its handoff note and shows gate failures', async function () {
  const panel = await openPanel({
    existing: true,
    catalog: PIPELINE_CATALOG,
    initialPipelineRun: PIPELINE_RUN
  })
  panel.typeByLabel('Handoff note', 'Ready to merge')
  await panel.click('Ask to advance')
  expect(pipelineControlCalls()).toHaveLength(1)
  const payload = pipelineControlCalls()[0][1].payload
  expect(payload.controlAction).toBe('advance')
  expect(payload.stageId).toBe('review')
  expect(payload.handoffNote).toBe('Ready to merge')
  expect(payload.expectedRevision).toBe(3)
  panel.setControlResult({ ok: false, message: 'Gate did not pass yet.' })
  await panel.click('Ask to advance')
  expect(panel.text()).toContain('Gate did not pass yet.')
})

it('previews switch skips and missing inputs before sending the switch', async function () {
  const panel = await openPanel({
    existing: true,
    catalog: PIPELINE_CATALOG,
    initialPipelineRun: PIPELINE_RUN
  })
  await panel.selectByLabel('Start at', 'ship')
  expect(panel.text()).toContain('Skipped: Triage')
  expect(panel.text()).toContain('needs outputs from skipped stages')
  expect(panel.text()).toContain('sessions are still running')
  await panel.click('Switch pipeline')
  const payload = pipelineControlCalls().at(-1)[1].payload
  expect(payload.controlAction).toBe('switch')
  expect(payload.pipelineId).toBe('fix')
  expect(payload.startStageId).toBe('ship')
  expect(payload.runId).toBe('run1')
  expect(payload.expectedRevision).toBe(3)
})

it('asks before stopping and sends nothing until confirmed', async function () {
  const panel = await openPanel({
    existing: true,
    catalog: PIPELINE_CATALOG,
    initialPipelineRun: PIPELINE_RUN
  })
  await panel.click('Stop pipeline')
  expect(pipelineControlCalls()).toHaveLength(0)
  expect(panel.text()).toContain('Stopping ends this pipeline run.')
  await panel.click('Confirm stop')
  expect(pipelineControlCalls()).toHaveLength(1)
  const payload = pipelineControlCalls()[0][1].payload
  expect(payload.controlAction).toBe('stop')
  expect(payload.runId).toBe('run1')
  expect(payload.expectedRevision).toBe(3)
})

it('defaults the apply picker from the workstream tracker', async function () {
  const panel = await openPanel({ existing: true, catalog: PIPELINE_CATALOG })
  panel.update({
    tracker: {
      namespace: 'quirky.issues',
      projectKey: 'folder:p1',
      uid: 'issue-1',
      id: 'OPS-1',
      revision: 1
    }
  })
  await panel.refresh()
  expect(panel.selectValue('Pipeline')).toBe('feature')
  expect(panel.text()).toContain('default for task issues')
})

it('keeps pipeline controls off a read-only device', async function () {
  const panel = await openPanel({
    existing: true,
    catalog: PIPELINE_CATALOG,
    initialPipelineRun: PIPELINE_RUN,
    canControlOption: false
  })
  expect(panel.text()).toContain('Pipeline · Feature')
  expect(panel.button('Ask to advance')).toBeNull()
  expect(panel.button('Switch pipeline')).toBeNull()
  expect(panel.button('Stop pipeline')).toBeNull()
})
