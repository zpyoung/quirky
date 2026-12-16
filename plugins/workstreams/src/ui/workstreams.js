import { invoke, onPanelSlot, registerView } from '@quirky/plugin-sdk/panel'
import { pickLocale } from './locales.js'

const t = pickLocale(navigator.language)

const state = {
  projectKey: '',
  projects: [],
  tab: 'active',
  selectedId: null,
  active: [],
  archived: [],
  archiveQuery: '',
  draftName: '',
  draftGoal: '',
  draftTodo: '',
  draftRule: '',
  closePreview: null,
  liaisonPolicy: null
}

const titleEl = document.getElementById('ws-title')
const projectEl = document.getElementById('ws-project')
const statusEl = document.getElementById('ws-status')
const rootEl = document.getElementById('ws-root')
const refreshBtn = document.getElementById('ws-refresh')
const tabBtns = Array.from(document.querySelectorAll('[role="tab"]'))

titleEl.textContent = t.title
refreshBtn.textContent = t.refresh

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') {
      node.textContent = v
    } else if (k === 'className') {
      node.className = v
    } else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v)
    } else if (v !== undefined && v !== null) {
      node.setAttribute(k, String(v))
    }
  }
  for (const child of children) {
    if (typeof child === 'string') {
      node.appendChild(document.createTextNode(child))
    } else if (child) {
      node.appendChild(child)
    }
  }
  return node
}

registerView(
  1,
  () => ({
    projectKey: state.projectKey,
    tab: state.tab,
    selectedId: state.selectedId,
    archiveQuery: state.archiveQuery,
    draftName: state.draftName,
    draftGoal: state.draftGoal,
    draftTodo: state.draftTodo,
    draftRule: state.draftRule
  }),
  (saved) => {
    if (!saved || typeof saved !== 'object') {
      return
    }
    Object.assign(state, saved)
    render()
  }
)

function selectWorkstream(id) {
  if (state.selectedId !== id) {
    state.draftTodo = ''
    state.draftRule = ''
    state.closePreview = null
    state.selectedId = id
  }
}

let readVersion = 0

async function loadData(dashboardId) {
  const version = ++readVersion
  if (!state.projectKey) {
    statusEl.textContent = 'No approved projects granted to Workstreams.'
    rootEl.replaceChildren()
    return
  }
  statusEl.textContent = 'Loading…'
  const projectKey = state.projectKey
  const data = await invoke('panel.read', {
    projectKey,
    view: 'overview',
    includeArchived: true,
    query: state.tab === 'archive' ? state.archiveQuery : undefined
  })
  if (version !== readVersion) {
    return
  }
  state.active = data.active || []
  state.archived = data.archived || []
  state.liaisonPolicy = data.liaisonPolicy || null
  if (dashboardId) {
    selectDashboard(dashboardId)
  }
  if (state.tab === 'active' && !state.active.some((ws) => ws.id === state.selectedId)) {
    selectWorkstream(null)
  }
  statusEl.textContent = `${state.active.length} active · ${state.archived.length} archived${
    state.liaisonPolicy ? ` · ${state.liaisonPolicy.fallbackToOwnerNotice}` : ''
  }`
  render()
}

function renderActiveTab() {
  const selected = state.active.find((ws) => ws.id === state.selectedId)
  if (selected) {
    return renderDashboard(selected)
  }
  const createCard = el('div', { className: 'ws-card' }, [
    el('strong', { text: t.newWorkstream }),
    (() => {
      const inp = el('input', {
        className: 'ws-input',
        'aria-label': t.namePlaceholder,
        placeholder: t.namePlaceholder,
        value: state.draftName
      })
      inp.addEventListener('input', (e) => {
        state.draftName = e.target.value
      })
      return inp
    })(),
    (() => {
      const inp = el('input', {
        className: 'ws-input',
        'aria-label': t.goalPlaceholder,
        placeholder: t.goalPlaceholder,
        value: state.draftGoal
      })
      inp.addEventListener('input', (e) => {
        state.draftGoal = e.target.value
      })
      return inp
    })(),
    el('button', {
      type: 'button',
      text: t.create,
      onClick: async () => {
        if (!state.draftName.trim()) {
          return
        }
        const res = await invoke('panel.action', {
          projectKey: state.projectKey,
          action: 'workstream.create',
          payload: { name: state.draftName.trim(), goal: state.draftGoal.trim() }
        })
        if (res.status === 'created') {
          selectWorkstream(res.workstream.id)
          state.draftName = ''
          state.draftGoal = ''
          await loadData()
        }
      }
    })
  ])

  const listCard = el('div', { className: 'ws-card' }, [
    el('strong', { text: `${t.active} (${state.active.length})` }),
    ...(state.active.length
      ? state.active.map((ws) =>
          el('button', {
            type: 'button',
            'data-workstream': ws.id,
            text: `${ws.name} · ${t.todos}: ${ws.todos.length}`,
            onClick: () => {
              selectWorkstream(ws.id)
              render()
              rootEl.querySelector('h1').focus()
            }
          })
        )
      : [el('p', { text: t.noActive })])
  ])

  return el('div', { className: 'ws-grid ws-list' }, [createCard, listCard])
}

function renderDashboard(ws) {
  const archived = ws.status === 'archived'
  const done = ws.todos.filter((todo) => todo.state === 'done').length
  const pending = ws.decisions.filter((decision) => decision.state !== 'settled')
  const overview = el('header', { className: 'ws-overview' }, [
    el('button', {
      type: 'button',
      text: `← ${archived ? t.archive : t.back}`,
      onClick: () => {
        selectWorkstream(null)
        render()
        rootEl.querySelector(`[data-workstream="${CSS.escape(ws.id)}"]`)?.focus()
      }
    }),
    el('h1', { text: ws.name, tabindex: -1 }),
    ws.goal && el('p', { text: ws.goal }),
    ws.summary?.stand && el('p', { text: ws.summary.stand }),
    ws.summary?.next && el('p', {}, [el('strong', { text: `${t.next}: ` }), ws.summary.next]),
    ws.summary?.risks && el('p', {}, [el('strong', { text: `${t.risks}: ` }), ws.summary.risks])
  ])
  const progress = el('div', { className: 'ws-card' }, [
    el('strong', { text: ws.todos.length ? t.completed : t.todos }),
    el('span', { text: ws.todos.length ? `${done} / ${ws.todos.length}` : t.noTasks }),
    ws.todos.length > 0 &&
      el('progress', {
        'aria-label': t.completed,
        value: done,
        max: ws.todos.length
      })
  ])
  const decisions = el('div', { className: 'ws-card' }, [
    el('strong', { text: `${t.pending} (${pending.length})` }),
    ...pending.map((decision) => el('div', { text: decision.question })),
    pending.length > 0 &&
      el('button', {
        type: 'button',
        text: t.decisions,
        onClick: () => document.querySelector('[data-tab="decisions"]').click()
      })
  ])
  const workspaces = el('div', { className: 'ws-card' }, [
    el('strong', { text: `${t.workspaces} (${ws.members.length})` }),
    ...ws.members.map((member) => el('div', { text: member.label }))
  ])
  const metrics = el('div', { className: 'ws-metrics' }, [progress, decisions, workspaces])
  if (archived) {
    return el('article', { className: 'ws-dashboard' }, [
      overview,
      metrics,
      el('section', { className: 'ws-card' }, [
        el('strong', { text: t.todos }),
        ...ws.todos.map((todo) => el('div', { text: `[${todo.state}] ${todo.text}` }))
      ]),
      reopenButton(ws)
    ])
  }
  const todoInput = el('input', {
    className: 'ws-input',
    'aria-label': t.todoPlaceholder,
    placeholder: t.todoPlaceholder,
    value: state.draftTodo
  })
  todoInput.addEventListener('input', (e) => {
    state.draftTodo = e.target.value
  })

  const ruleInput = el('input', {
    className: 'ws-input',
    'aria-label': t.rulePlaceholder,
    placeholder: t.rulePlaceholder,
    value: state.draftRule
  })
  ruleInput.addEventListener('input', (e) => {
    state.draftRule = e.target.value
  })

  const closeSection = state.closePreview
    ? el('div', { className: 'ws-card' }, [
        el('strong', { text: `${t.closePreview} (${state.closePreview.members.length} members)` }),
        ...state.closePreview.members.map((m) =>
          el('div', { text: `${m.label} (${m.kind}): ${m.safetyReason}` })
        ),
        el('button', {
          type: 'button',
          text: t.confirmClose,
          onClick: async () => {
            await invoke('panel.action', {
              projectKey: state.projectKey,
              action: 'close.commit',
              payload: {
                workstreamId: ws.id,
                previewId: state.closePreview.previewId,
                removeMemberKeys: state.closePreview.members
                  .filter((m) => m.preselectedRemove)
                  .map((m) => m.memberKey)
              }
            })
            state.closePreview = null
            await loadData()
          }
        })
      ])
    : null

  const controls = el('div', { className: 'ws-row' }, [
    el('button', {
      type: 'button',
      text: ws.liaisonEnabled ? t.liaisonOn : t.liaisonOff,
      onClick: async () => {
        await invoke('panel.action', {
          projectKey: state.projectKey,
          action: 'liaison.toggle',
          payload: { workstreamId: ws.id, enabled: !ws.liaisonEnabled }
        })
        await loadData()
      }
    }),
    el('button', {
      type: 'button',
      text: t.closePreview,
      onClick: async () => {
        const res = await invoke('panel.action', {
          projectKey: state.projectKey,
          action: 'close.preview',
          payload: { workstreamId: ws.id }
        })
        if (res.ok && state.selectedId === ws.id) {
          state.closePreview = res.preview
          render()
        }
      }
    })
  ])
  const tasks = el('section', { className: 'ws-card' }, [
    el('strong', { text: t.todos }),
    el('div', { className: 'ws-row' }, [
      todoInput,
      el('button', {
        type: 'button',
        text: t.addTodo,
        onClick: async () => {
          if (!state.draftTodo.trim()) {
            return
          }
          await invoke('panel.action', {
            projectKey: state.projectKey,
            action: 'todo.add',
            payload: { workstreamId: ws.id, text: state.draftTodo.trim() }
          })
          state.draftTodo = ''
          await loadData()
        }
      })
    ]),
    ...ws.todos.map((todo) =>
      el('div', { className: 'ws-row' }, [
        el('span', { text: `[${todo.state}] ${todo.text}` }),
        el('button', {
          type: 'button',
          text: todo.state === 'done' ? 'Reopen task' : 'Complete',
          onClick: async () => {
            await invoke('panel.action', {
              projectKey: state.projectKey,
              action: 'todo.update',
              payload: {
                workstreamId: ws.id,
                todoId: todo.id,
                state: todo.state === 'done' ? 'open' : 'done'
              }
            })
            await loadData()
          }
        })
      ])
    )
  ])
  const rules = el('section', { className: 'ws-card' }, [
    el('strong', { text: t.rules }),
    el('div', { className: 'ws-row' }, [
      ruleInput,
      el('button', {
        type: 'button',
        text: t.addRule,
        onClick: async () => {
          if (!state.draftRule.trim()) {
            return
          }
          await invoke('panel.action', {
            projectKey: state.projectKey,
            action: 'rule.add',
            payload: { workstreamId: ws.id, text: state.draftRule.trim() }
          })
          state.draftRule = ''
          await loadData()
        }
      })
    ]),
    ...ws.rules.map((r) => el('div', { text: `• ${r.text}` }))
  ])
  return el('article', { className: 'ws-dashboard' }, [
    overview,
    metrics,
    el('div', { className: 'ws-grid' }, [tasks, rules]),
    controls,
    closeSection
  ])
}

function renderDecisionsTab() {
  const allDecisions = state.active.flatMap((ws) => ws.decisions.map((dec) => ({ ws, dec })))
  return el('div', { className: 'ws-card' }, [
    el('strong', { text: `${t.decisions} (${allDecisions.length})` }),
    ...(allDecisions.length
      ? allDecisions.map(({ ws, dec }) =>
          el('div', { className: 'ws-row' }, [
            el('span', { text: `[${dec.state}] ${ws.name}: ${dec.question}` }),
            dec.state !== 'settled'
              ? el('button', {
                  type: 'button',
                  text: 'Approve',
                  onClick: async () => {
                    await invoke('panel.action', {
                      projectKey: state.projectKey,
                      action: 'decision.answer',
                      payload: {
                        workstreamId: ws.id,
                        decisionId: dec.id,
                        optionId: dec.options[0]?.id ?? null,
                        text: 'Approved'
                      }
                    })
                    await loadData()
                  }
                })
              : el('span', { text: `Settled by ${dec.answeredBy ?? 'owner'}` })
          ])
        )
      : [el('p', { text: 'No decisions recorded.' })])
  ])
}

function reopenButton(ws) {
  return el('button', {
    type: 'button',
    text: t.reopen,
    onClick: async () => {
      await invoke('panel.action', {
        projectKey: state.projectKey,
        action: 'workstream.reopen',
        payload: { workstreamId: ws.id }
      })
      state.tab = 'active'
      selectWorkstream(ws.id)
      await loadData()
    }
  })
}

function renderArchiveTab() {
  const selected = state.archived.find((ws) => ws.id === state.selectedId)
  if (selected) {
    return renderDashboard(selected)
  }
  const search = el('input', {
    className: 'ws-input',
    'aria-label': t.searchArchive,
    placeholder: t.searchArchive,
    value: state.archiveQuery
  })
  search.addEventListener('input', (e) => {
    state.archiveQuery = e.target.value
  })
  return el('div', { className: 'ws-card' }, [
    el('div', { className: 'ws-row' }, [
      search,
      el('button', { type: 'button', text: 'Search', onClick: () => void loadData() })
    ]),
    ...(state.archived.length
      ? state.archived.map((ws) =>
          el('div', { className: 'ws-row' }, [
            el('button', {
              type: 'button',
              'data-workstream': ws.id,
              text: ws.name,
              onClick: () => {
                selectWorkstream(ws.id)
                render()
                rootEl.querySelector('h1').focus()
              }
            }),
            reopenButton(ws)
          ])
        )
      : [el('p', { text: t.noArchived })])
  ])
}

function render() {
  for (const btn of tabBtns) {
    const tab = btn.getAttribute('data-tab')
    btn.setAttribute('aria-selected', String(tab === state.tab))
    if (tab === 'active') {
      btn.textContent = t.active
    }
    if (tab === 'decisions') {
      btn.textContent = t.decisions
    }
    if (tab === 'archive') {
      btn.textContent = t.archive
    }
  }
  const view =
    state.tab === 'decisions'
      ? renderDecisionsTab()
      : state.tab === 'archive'
        ? renderArchiveTab()
        : renderActiveTab()
  rootEl.replaceChildren(view)
}

for (const btn of tabBtns) {
  btn.addEventListener('click', () => {
    state.tab = btn.getAttribute('data-tab') || 'active'
    void loadData()
  })
}
refreshBtn.addEventListener('click', () => void loadData())
projectEl.addEventListener('change', () => {
  state.projectKey = projectEl.value
  selectWorkstream(null)
  rootEl.replaceChildren()
  void loadData()
})

async function init() {
  const res = await invoke('panel.projects', {})
  state.projects = res.projects || []
  projectEl.replaceChildren(
    ...state.projects.map((p) => el('option', { value: p.key, text: p.label }))
  )
  if (!state.projectKey || !state.projects.some((p) => p.key === state.projectKey)) {
    state.projectKey = state.projects[0]?.key || ''
  }
  projectEl.value = state.projectKey
  await loadData()
}

function selectDashboard(id) {
  state.tab = state.archived.some((ws) => ws.id === id) ? 'archive' : 'active'
  selectWorkstream(id)
}

let initializing = true
const initialized = init().then(() => {
  initializing = false
})
onPanelSlot(async ({ slotId, projectKey, resourceId }) => {
  if (slotId !== 'workstreams-workspace' || !projectKey) {
    return
  }
  if (initializing) {
    await initialized
    if (resourceId && state.projectKey === projectKey && state.tab === 'active') {
      selectDashboard(resourceId)
      render()
      return
    }
  }
  if (!state.projects.some((project) => project.key === projectKey)) {
    return
  }
  if (state.projectKey !== projectKey) {
    selectWorkstream(null)
    state.projectKey = projectKey
    projectEl.value = projectKey
    rootEl.replaceChildren()
  }
  state.tab = 'active'
  state.archiveQuery = ''
  await loadData(resourceId)
})
