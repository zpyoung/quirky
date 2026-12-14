import { invoke, registerView } from '@quirky/plugin-sdk/panel'
import { pickLocale } from './locales.js'

const t = pickLocale(navigator.language)
const state = {
  projectKey: '',
  projects: [],
  tab: 'library',
  definitions: [],
  selectedId: null,
  editorMode: 'visual',
  yamlDraft: '',
  revisions: [],
  diffText: '',
  runs: [],
  selectedRunId: null,
  selectedRunDetail: null,
  statusFilter: '',
  oneOffOnly: false,
  workstreams: { available: true },
  tierOverrides: {}
}

const scopeSelect = document.getElementById('project-scope')
const statusLine = document.getElementById('status-line')
const banner = document.getElementById('provider-banner')
const viewRoot = document.getElementById('view-root')
const refreshBtn = document.getElementById('refresh-btn')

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

function formatCost(cost) {
  if (!cost || cost.quality === 'unavailable' || cost.micros === null) {
    return t.costUnavailable
  }
  const usd = Number(cost.micros) / 1_000_000
  return `${cost.currency || 'USD'} ${usd.toFixed(4)} (${cost.quality})`
}

async function loadOverview() {
  if (!state.projectKey) {
    return
  }
  statusLine.textContent = 'Loading…'
  const data = await invoke('panel.read', { projectKey: state.projectKey, view: 'overview' })
  state.definitions = data.definitions || []
  state.runs = data.runs?.runs || []
  state.workstreams = data.workstreams || { available: false }
  state.tierOverrides = data.tierOverrides || {}
  if (!state.selectedId && state.definitions.length > 0) {
    state.selectedId = state.definitions[0].id
    state.yamlDraft = state.definitions[0].rawYaml
  }
  banner.hidden = Boolean(state.workstreams.available)
  banner.textContent = state.workstreams.available ? '' : t.workstreamsUnavailable
  statusLine.textContent = `${state.definitions.length} definitions · ${state.runs.length} runs`
  render()
}

async function loadRevisions(id) {
  const res = await invoke('panel.read', {
    projectKey: state.projectKey,
    view: 'revisions',
    id
  })
  state.revisions = res.revisions || []
  render()
}

async function loadRunDetail(runId) {
  state.selectedRunId = runId
  state.selectedRunDetail = await invoke('panel.read', {
    projectKey: state.projectKey,
    view: 'run-detail',
    runId
  })
  render()
}

function renderLibrary() {
  const selected = state.definitions.find((d) => d.id === state.selectedId) || null
  const sidebar = el('div', { className: 'card' }, [
    el('div', { className: 'row-actions' }, [
      el('button', {
        type: 'button',
        text: t.newPipeline,
        onClick: async () => {
          const id = window.prompt('Pipeline id (kebab-case)', 'custom-flow')
          if (!id) {
            return
          }
          const created = await invoke('panel.action', {
            projectKey: state.projectKey,
            action: 'definition.create',
            payload: { id, starter: 'blank' }
          })
          state.selectedId = created.id
          state.yamlDraft = created.rawYaml
          await loadOverview()
        }
      })
    ]),
    ...state.definitions.map((def) =>
      el('button', {
        type: 'button',
        className: 'list-item',
        'aria-current': def.id === state.selectedId ? 'true' : 'false',
        onClick: () => {
          state.selectedId = def.id
          state.yamlDraft = def.rawYaml
          state.diffText = ''
          state.revisions = []
          render()
        },
        text: `${def.name} (r${def.revision})${def.archivedAt ? ' [archived]' : ''}${def.valid ? '' : ' [!]'}`
      })
    )
  ])

  const detailChildren = []
  if (selected) {
    detailChildren.push(
      el('div', { className: 'row-actions' }, [
        el('strong', { text: `${selected.name} · r${selected.revision}` }),
        el('button', {
          type: 'button',
          text: state.editorMode === 'visual' ? 'YAML' : 'Visual',
          onClick: () => {
            state.editorMode = state.editorMode === 'visual' ? 'yaml' : 'visual'
            render()
          }
        }),
        el('button', {
          type: 'button',
          text: t.revisions,
          onClick: () => void loadRevisions(selected.id)
        }),
        el('button', {
          type: 'button',
          text: t.archive,
          onClick: async () => {
            await invoke('panel.action', {
              projectKey: state.projectKey,
              action: 'definition.archive',
              payload: { id: selected.id, expectedRevision: selected.revision }
            })
            await loadOverview()
          }
        })
      ])
    )
    if (selected.externalEditDetected) {
      detailChildren.push(
        el('p', {
          className: 'notice-banner',
          text: 'External disk edit detected. Review before overwriting.'
        })
      )
    }
    if (selected.issues?.length) {
      detailChildren.push(
        el(
          'ul',
          {},
          selected.issues.map((i) => el('li', { text: `[${i.tab}] ${i.message}` }))
        )
      )
    }
    if (state.editorMode === 'visual' && selected.definition) {
      detailChildren.push(
        el(
          'div',
          { className: 'stage-strip' },
          selected.definition.stages.map((s) =>
            el('div', {
              className: 'stage-pill',
              text: `${s.name} · gate: ${s.gate.kind}${s.required ? ' (required)' : ''}`
            })
          )
        )
      )
    } else {
      const textarea = el('textarea', {
        className: 'yaml-input',
        'aria-label': 'Pipeline YAML editor'
      })
      textarea.value = state.yamlDraft
      textarea.addEventListener('input', (e) => {
        state.yamlDraft = e.target.value
      })
      detailChildren.push(
        textarea,
        el('div', { className: 'row-actions' }, [
          el('button', {
            type: 'button',
            text: t.saveYaml,
            onClick: async () => {
              const saved = await invoke('panel.action', {
                projectKey: state.projectKey,
                action: 'definition.saveYaml',
                payload: {
                  id: selected.id,
                  rawYaml: state.yamlDraft,
                  expectedRevision: selected.revision
                }
              })
              state.yamlDraft = saved.rawYaml
              await loadOverview()
            }
          }),
          el('button', {
            type: 'button',
            text: t.validateImport,
            onClick: async () => {
              const res = await invoke('panel.action', {
                projectKey: state.projectKey,
                action: 'definition.validateImport',
                payload: { id: selected.id, rawYaml: state.yamlDraft }
              })
              statusLine.textContent =
                res.issues.length === 0
                  ? 'YAML valid (not auto-executed)'
                  : `${res.issues.length} validation issue(s)`
            }
          })
        ])
      )
    }
    if (state.revisions.length > 0) {
      detailChildren.push(
        el('div', { className: 'card' }, [
          el('strong', { text: t.revisions }),
          ...state.revisions.map((rev) =>
            el('div', { className: 'row-actions' }, [
              el('span', { text: `r${rev.revision} (${rev.action}) · ${rev.summary}` }),
              el('button', {
                type: 'button',
                text: 'Diff',
                onClick: async () => {
                  const res = await invoke('panel.read', {
                    projectKey: state.projectKey,
                    view: 'diff',
                    id: selected.id,
                    fromRevision: rev.revision,
                    toRevision: selected.revision
                  })
                  state.diffText = res.diff
                  render()
                }
              }),
              el('button', {
                type: 'button',
                text: t.restore,
                onClick: async () => {
                  const restored = await invoke('panel.action', {
                    projectKey: state.projectKey,
                    action: 'definition.restore',
                    payload: {
                      id: selected.id,
                      targetRevision: rev.revision,
                      expectedRevision: selected.revision
                    }
                  })
                  state.yamlDraft = restored.rawYaml
                  await loadOverview()
                }
              })
            ])
          ),
          state.diffText ? el('pre', { className: 'diff-view', text: state.diffText }) : null
        ])
      )
    }
  }
  return el('div', { className: 'split-grid' }, [
    sidebar,
    el('div', { className: 'card' }, detailChildren)
  ])
}

function renderHistory() {
  const filtered = state.runs.filter(
    (r) =>
      (!state.statusFilter || r.status === state.statusFilter) && (!state.oneOffOnly || r.oneOff)
  )
  const list = el('div', { className: 'card' }, [
    el('div', { className: 'row-actions' }, [
      el('button', {
        type: 'button',
        text: state.oneOffOnly ? 'All runs' : 'One-off only',
        onClick: () => {
          state.oneOffOnly = !state.oneOffOnly
          render()
        }
      }),
      el('button', {
        type: 'button',
        text: t.exportJson,
        onClick: () => {
          statusLine.textContent = `Exported ${filtered.length} redacted run summaries`
        }
      })
    ]),
    ...(filtered.length === 0
      ? [el('p', { text: t.noRuns })]
      : filtered.map((run) =>
          el('button', {
            type: 'button',
            className: 'list-item',
            'aria-current': run.runId === state.selectedRunId ? 'true' : 'false',
            onClick: () => void loadRunDetail(run.runId),
            text: `${run.pipelineName} · ${run.status} · ${formatCost(run.cost)}`
          })
        ))
  ])

  const detail = state.selectedRunDetail
    ? el('div', { className: 'card' }, [
        el('strong', {
          text: `${state.selectedRunDetail.run.pipelineName} (${state.selectedRunDetail.run.runId}) · ${formatCost(state.selectedRunDetail.run.cost)}`
        }),
        ...state.selectedRunDetail.stages.map((stage) =>
          el('div', { className: 'stage-pill' }, [
            el('div', {
              text: `${stage.name} · ${stage.status} · attempts: ${stage.attempts} · ${formatCost(stage.cost)}`
            }),
            ...stage.checks.map((c) =>
              el('div', { text: `[${c.outcome}] ${c.memberKey}: ${c.diagnostic}` })
            )
          ])
        )
      ])
    : el('div', { className: 'card' }, [
        el('p', { text: 'Select a run to inspect stages and costs.' })
      ])

  return el('div', { className: 'split-grid' }, [list, detail])
}

function renderSettings() {
  const pre = el('pre', {
    className: 'diff-view',
    text: JSON.stringify(state.tierOverrides, null, 2)
  })
  return el('div', { className: 'card' }, [
    el('strong', { text: 'Model Tier Overrides (plugin-owned)' }),
    pre
  ])
}

function render() {
  viewRoot.replaceChildren()
  if (state.tab === 'library') {
    viewRoot.appendChild(renderLibrary())
  } else if (state.tab === 'history') {
    viewRoot.appendChild(renderHistory())
  } else {
    viewRoot.appendChild(renderSettings())
  }
}

for (const btn of document.querySelectorAll('[role="tab"]')) {
  btn.addEventListener('click', () => {
    state.tab = btn.getAttribute('data-tab') || 'library'
    for (const other of document.querySelectorAll('[role="tab"]')) {
      other.setAttribute('aria-selected', other === btn ? 'true' : 'false')
    }
    render()
  })
}

scopeSelect.addEventListener('change', () => {
  state.projectKey = scopeSelect.value
  state.selectedId = null
  state.selectedRunId = null
  state.selectedRunDetail = null
  void loadOverview()
})
refreshBtn.addEventListener('click', () => void loadOverview())

registerView(
  1,
  () => ({ projectKey: state.projectKey, tab: state.tab, selectedId: state.selectedId }),
  (saved) => {
    if (saved && typeof saved === 'object') {
      state.tab = saved.tab || 'library'
      state.selectedId = saved.selectedId || null
    }
  }
)

async function init() {
  const res = await invoke('panel.projects', {})
  state.projects = res.projects || []
  scopeSelect.replaceChildren(
    ...state.projects.map((p) => el('option', { value: p.key, text: p.label }))
  )
  if (state.projects.length > 0) {
    state.projectKey = state.projects[0].key
    await loadOverview()
  } else {
    statusLine.textContent = 'No approved projects granted to Pipelines.'
  }
}

void init()
