import {
  invoke,
  onPanelShown,
  onPanelSlot,
  openAgentSession,
  registerView
} from '@quirky/plugin-sdk/panel'
import { createLinkedResources } from './linked-resources.js'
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
  /** The archived workstream whose resources are open. */
  archiveShownId: null,
  draftName: '',
  draftGoal: '',
  draftTodo: '',
  draftRule: '',
  closePreview: null,
  liaisonPolicy: null,
  progress: null,
  progressStatus: 'loading',
  draftPipelinePicked: undefined,
  pipelineCatalog: { available: false, definitions: [] },
  canControl: true,
  pipelineRun: null,
  pipelineAvailable: false,
  pipelinePick: undefined,
  pipelineStartStageId: undefined,
  handoffDraft: '',
  pipelineConfirmStop: false,
  pipelinePending: false,
  pipelineError: '',
  pipelineNotice: '',
  pipelineOps: {},
  createOperationId: '',
  createPipelineOperationId: '',
  pendingPipelineApply: null,
  openHandoffs: {},
  sessionNotice: ''
}

let loadSequence = 0
const progressVersions = new Map()
const rowProgressById = new Map()
const rowPipelineById = new Map()
const pendingActions = new Map()
const actionErrors = new Map()
const answerNotices = new Map()
/** What Needs you or a linked resource asked to show; kept until the project's workstreams load. */
let target = null
let targeted = false
let projectsLoaded = false
let creating = false

async function workstreamAction(ws, action, payload, onSuccess) {
  const projectKey = state.projectKey
  const key = `${projectKey}:${ws.id}`
  if (pendingActions.has(key)) {
    return
  }
  pendingActions.set(key, action)
  actionErrors.delete(key)
  render()
  try {
    const result = await invoke('panel.action', {
      projectKey,
      action,
      payload: { workstreamId: ws.id, ...payload }
    })
    if (result.ok === false || result.status === 'refused' || result.status === 'partial_failure') {
      throw new Error(result.reason || 'The action could not be completed. Refresh and try again.')
    }
    if (projectKey === state.projectKey && ws.id === state.selectedId) {
      await onSuccess(result)
    }
  } catch (error) {
    if (
      action === 'workstream.restart' &&
      projectKey === state.projectKey &&
      ws.id === state.selectedId
    ) {
      await loadProgress()
    }
    actionErrors.set(key, error instanceof Error ? error.message : String(error))
  } finally {
    pendingActions.delete(key)
    render()
  }
}

function nextProgressVersion(workstreamId) {
  const version = (progressVersions.get(workstreamId) ?? 0) + 1
  progressVersions.set(workstreamId, version)
  return version
}

const titleEl = document.getElementById('ws-title')
const projectEl = document.getElementById('ws-project')
const statusEl = document.getElementById('ws-status')
const rootEl = document.getElementById('ws-root')
const refreshBtn = document.getElementById('ws-refresh')
const tabBtns = Array.from(document.querySelectorAll('[role="tab"]'))
let statusRefreshTimer
let statusRefreshVersion = 0
const startupDeadlines = new Map()
const STARTUP_REFRESH_MS = 30_000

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

const linkedResources = createLinkedResources(t.resources, el)

const NONE_PIPELINE_OPTION = '__none__'

function fmt(text, values) {
  let out = String(text || '')
  for (const [k, v] of Object.entries(values || {})) {
    out = out.split(`{${k}}`).join(String(v))
  }
  return out
}

function randomId(prefix) {
  const hasUuid = window.crypto ? typeof window.crypto.randomUUID === 'function' : false
  const uuid = hasUuid
    ? window.crypto.randomUUID()
    : `${Date.now()}_${Math.random().toString(36).slice(2)}`
  return `${prefix}${uuid}`
}

function inferTrackerKind(tracker) {
  if (!tracker || !tracker.namespace) {
    return null
  }
  const ns = String(tracker.namespace).toLowerCase()
  if (ns.includes('quirky')) {
    return tracker.quirkyKind || 'task'
  }
  if (ns.includes('jira')) {
    return 'task'
  }
  return 'task'
}

function pipelineDefinitions() {
  return state.pipelineCatalog ? state.pipelineCatalog.definitions || [] : []
}

function resolvePipelineSelection(definitions, picked, inferredKind) {
  if (picked === NONE_PIPELINE_OPTION) {
    return { value: NONE_PIPELINE_OPTION, definition: null }
  }
  const byId = function (d) {
    return d.id === picked
  }
  const chosen = picked ? definitions.find(byId) : null
  if (chosen) {
    return { value: chosen.id, definition: chosen }
  }
  const isDefault = function (d) {
    return (d.defaultFor || []).includes(inferredKind)
  }
  const fallback = inferredKind ? definitions.find(isDefault) : null
  return fallback
    ? { value: fallback.id, definition: fallback }
    : { value: NONE_PIPELINE_OPTION, definition: null }
}

function previewSwitch(definition, run, startStageId) {
  const stages = definition ? definition.stages || [] : []
  const byId = function (s) {
    return s.id === startStageId
  }
  const startStage = stages.find(byId) || stages[0] || null
  const startIndex = startStage ? stages.indexOf(startStage) : -1
  const priorStages = startIndex === 0 ? [] : stages.slice(0, Math.max(0, startIndex))
  const passedNames = (run ? run.stages || [] : [])
    .filter(function (s) {
      return s.status === 'passed'
    })
    .map(function (s) {
      return s.name
    })
  const preservedNames = []
  const skippedNames = []
  const skippedIds = []
  for (const stage of priorStages) {
    if (passedNames.includes(stage.name)) {
      preservedNames.push(stage.name)
    } else {
      skippedNames.push(stage.name)
      skippedIds.push(stage.id)
    }
  }
  const needsSkipped = function (i) {
    return skippedIds.includes(i.stageId)
  }
  const missingInputs = startStage ? (startStage.inputs || []).some(needsSkipped) : false
  return { startStage, priorStages, preservedNames, skippedNames, missingInputs }
}

function summarizeRun(run) {
  if (!run) {
    return {
      currentStage: null,
      currentIndex: -1,
      passedCount: 0,
      totalStages: 0,
      runningSessions: 0,
      pendingDecisions: []
    }
  }
  let runningSessions = 0
  const pendingDecisions = []
  for (const stage of run.stages || []) {
    runningSessions += (stage.sessions || []).filter(function (s) {
      return s.endedAt === null
    }).length
    for (const d of stage.pendingDecisions || []) {
      if (!pendingDecisions.includes(d)) {
        pendingDecisions.push(d)
      }
    }
  }
  const isCurrent = function (s) {
    return s.id === run.currentStageId
  }
  const isRunning = function (s) {
    return s.status === 'running' ? true : s.status === 'waiting-on-you'
  }
  const currentIndex = run.currentStageId
    ? (run.stages || []).findIndex(isCurrent)
    : (run.stages || []).findIndex(isRunning)
  return {
    currentStage: currentIndex === -1 ? null : (run.stages || [])[currentIndex] || null,
    currentIndex,
    passedCount: (run.stages || []).filter(function (s) {
      return s.status === 'passed'
    }).length,
    totalStages: (run.stages || []).length,
    runningSessions,
    pendingDecisions
  }
}

function resetPipelineDrafts() {
  state.pipelinePick = undefined
  state.pipelineStartStageId = undefined
  state.handoffDraft = ''
  state.pipelineConfirmStop = false
  state.pipelineError = ''
  state.pipelineNotice = ''
  state.sessionNotice = ''
  state.openHandoffs = {}
}

function pipelineOperationIdFor(key) {
  if (!state.pipelineOps[key]) {
    state.pipelineOps[key] = randomId('pipeline_')
  }
  return state.pipelineOps[key]
}

async function pipelineControl(ws, payload, opKey) {
  if (state.pipelinePending) {
    return { ok: false }
  }
  state.pipelinePending = true
  state.pipelineError = ''
  state.pipelineNotice = ''
  render()
  try {
    const operationId = payload.operationId || pipelineOperationIdFor(opKey)
    const res = await invoke('panel.action', {
      projectKey: state.projectKey,
      action: 'pipeline.control',
      payload: { ...payload, workstreamId: ws.id, operationId }
    })
    if (res ? res.ok === false : true) {
      state.pipelineError = res ? res.message || t.pipelines.failed : t.pipelines.failed
      return res || { ok: false }
    }
    delete state.pipelineOps[opKey]
    if (res ? res.message : null) {
      state.pipelineNotice = res.message
    }
    return res
  } catch (error) {
    state.pipelineError = error instanceof Error ? error.message : String(error)
    return { ok: false }
  } finally {
    state.pipelinePending = false
  }
}

async function openInteractiveSession(session) {
  state.sessionNotice = ''
  let opened = false
  try {
    opened = await openAgentSession({
      projectKey: state.projectKey,
      sessionId: session.sessionId
    })
  } catch {
    opened = false
  }
  if (!opened) {
    state.sessionNotice = fmt(t.pipelines.openSessionUnavailable, {
      sessionId: session.sessionId
    })
  }
  render()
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
    draftRule: state.draftRule,
    draftPipelinePicked: state.draftPipelinePicked
  }),
  (saved) => {
    if (!saved || typeof saved !== 'object') {
      return
    }
    // a target from Needs you outranks whatever the tab showed last
    Object.assign(
      state,
      saved,
      targeted ? { projectKey: state.projectKey, tab: state.tab, selectedId: state.selectedId } : {}
    )
    render()
  }
)

/**
 * Reloads the open tab. `inPlace` keeps the current progress on screen while the new reads
 * run, so a background refresh never flashes Loading or drops what the person is doing.
 */
async function loadData({ inPlace = false } = {}) {
  const sequence = ++loadSequence
  if (!inPlace) {
    progressVersions.clear()
    state.progress = null
    state.progressStatus = 'loading'
    rowProgressById.clear()
    rowPipelineById.clear()
  }
  if (!state.projectKey) {
    statusEl.textContent = 'No approved projects granted to Workstreams.'
    rootEl.replaceChildren()
    return
  }
  if (!inPlace) {
    statusEl.textContent = 'Loading…'
  }
  const data = await invoke('panel.read', {
    projectKey: state.projectKey,
    view: 'overview',
    includeArchived: true,
    query: state.tab === 'archive' ? state.archiveQuery : undefined
  })
  if (sequence !== loadSequence || (inPlace && creating)) {
    return
  }
  state.active = data.active || []
  state.archived = data.archived || []
  state.liaisonPolicy = data.liaisonPolicy || null
  state.pipelineCatalog = data.pipelineCatalog || { available: false, definitions: [] }
  if (typeof data.canControl === 'boolean') {
    state.canControl = data.canControl
  }
  const shownId = state.selectedId
  selectTargetWorkstream()
  if (!state.selectedId || !state.active.some((ws) => ws.id === state.selectedId)) {
    state.selectedId = state.active[0]?.id ?? null
  }
  if (state.selectedId !== shownId) {
    state.closePreview = null
    state.progress = null
    state.progressStatus = 'loading'
    state.pipelineRun = null
    state.pipelineAvailable = false
    resetPipelineDrafts()
  }
  updateCounts()
  const scroller = document.scrollingElement
  const scrollTop = scroller?.scrollTop
  render()
  if (scroller && typeof scrollTop === 'number') {
    scroller.scrollTop = scrollTop
  }
  linkedResources.refresh()
  void loadOtherProgress(sequence)
  await loadProgress({ inPlace })
}

async function refreshInPlace() {
  if (!state.projectKey || pendingActions.size > 0 || creating) {
    return
  }
  try {
    await loadData({ inPlace: true })
  } catch (error) {
    statusEl.textContent = `Could not refresh workstreams: ${error instanceof Error ? error.message : String(error)}`
  }
}

async function loadOtherProgress(sequence) {
  if (state.tab !== 'active') {
    return
  }
  const projectKey = state.projectKey
  const others = state.active.filter((ws) => ws.id !== state.selectedId)
  for (let index = 0; index < others.length; index += 3) {
    if (sequence !== loadSequence) {
      return
    }
    await Promise.all(
      others.slice(index, index + 3).map(async (ws) => {
        if (ws.id === state.selectedId) {
          return
        }
        const version = nextProgressVersion(ws.id)
        try {
          const data = await invoke('panel.read', {
            projectKey,
            view: 'detail',
            workstreamId: ws.id
          })
          if (sequence === loadSequence && version === progressVersions.get(ws.id)) {
            applyDetail(data, ws.id)
          }
        } catch {
          if (sequence === loadSequence && version === progressVersions.get(ws.id)) {
            applyDetail({}, ws.id)
          }
        }
      })
    )
  }
}

function updateCounts() {
  statusEl.textContent = `${state.active.length} active · ${state.archived.length} archived${
    state.liaisonPolicy ? ` · ${state.liaisonPolicy.fallbackToOwnerNotice}` : ''
  }`
}

async function loadProgress({ inPlace = false } = {}) {
  const sequence = loadSequence
  const projectKey = state.projectKey
  const workstreamId = state.selectedId
  if (!workstreamId || state.tab !== 'active') {
    return
  }
  const version = nextProgressVersion(workstreamId)
  if (!inPlace) {
    state.progress = null
    state.progressStatus = 'loading'
    updateProgress()
  }
  try {
    const data = await invoke('panel.read', { projectKey, view: 'detail', workstreamId })
    if (
      sequence !== loadSequence ||
      projectKey !== state.projectKey ||
      version !== progressVersions.get(workstreamId)
    ) {
      return
    }
    applyDetail(data, workstreamId)
  } catch {
    if (sequence === loadSequence && version === progressVersions.get(workstreamId)) {
      applyDetail({}, workstreamId)
    }
  }
}

function applyDetail(data, workstreamId) {
  const selected = workstreamId === state.selectedId
  rowProgressById.set(workstreamId, {
    progress: data.progress ?? null,
    status: data.progress ? 'checked' : 'unavailable'
  })
  const pipelineRun = data.pipeline ? data.pipeline.run || null : null
  rowPipelineById.set(workstreamId, pipelineRun)
  if (typeof data.canControl === 'boolean') {
    state.canControl = data.canControl
  }
  if (data.workstream?.id === workstreamId && data.workstream.status === 'archived') {
    state.active = state.active.filter((ws) => ws.id !== workstreamId)
    state.archived = [data.workstream, ...state.archived.filter((ws) => ws.id !== workstreamId)]
    if (selected) {
      state.selectedId = state.active[0]?.id ?? null
      state.closePreview = null
      state.progress = null
    }
    updateCounts()
    render()
    if (selected) {
      void loadProgress()
    }
    return
  }
  const previous = state.active.find((ws) => ws.id === workstreamId)
  const changed =
    data.workstream?.id === workstreamId &&
    JSON.stringify(previous) !== JSON.stringify(data.workstream)
  if (data.workstream?.id === workstreamId) {
    state.active = state.active.map((ws) => (ws.id === workstreamId ? data.workstream : ws))
  }
  if (selected) {
    state.progress = data.progress ?? null
    state.progressStatus = data.progress ? 'checked' : 'unavailable'
    state.pipelineRun = pipelineRun
    state.pipelineAvailable = data.pipeline ? Boolean(data.pipeline.available) : false
  }
  if (changed) {
    render()
  } else if (selected) {
    updateProgress()
  } else if (previous) {
    updateRowProgress(previous)
  }
}

function updateRowProgress(ws) {
  const step = document.getElementById(`ws-current-${ws.id}`)
  if (step) {
    step.textContent = rowProgress(ws)
  }
}

function updateProgress() {
  const ws = state.active.find((item) => item.id === state.selectedId)
  if (
    state.tab === 'active' &&
    ws &&
    Boolean(document.getElementById('ws-restart')) !== canRestartCoordinator(ws)
  ) {
    render()
    return
  }
  const section = document.getElementById('ws-progress')
  if (ws && section) {
    section.replaceWith(renderProgress(ws))
  }
  const pipelineSection = document.getElementById('ws-pipeline')
  const focusInPipeline = pipelineSection ? pipelineSection.contains(document.activeElement) : false
  if (ws ? pipelineSection : null) {
    if (!focusInPipeline) {
      pipelineSection.replaceWith(renderPipelineCard(ws))
    }
  }
  if (ws) {
    updateRowProgress(ws)
  }
  const status = rootEl.querySelector('[data-workstream-status]')
  if (ws && status?.getAttribute('data-workstream-status') === ws.id) {
    status.textContent = workstreamStatusText(ws)
  }
}

function currentStep(ws) {
  const p = t.progress
  const progress =
    ws.id === state.selectedId ? state.progress : rowProgressById.get(ws.id)?.progress
  if (!progress) {
    const status =
      ws.id === state.selectedId ? state.progressStatus : rowProgressById.get(ws.id)?.status
    return !status || status === 'loading' ? p.checking : p.unavailable
  }
  const step = p[progress.currentStep]
  return progress.agentsIdle
    ? [p.noAgentsWorking, step].filter(Boolean).join(' · ')
    : step || p.unavailable
}

function lastReport(ws) {
  const p = t.progress
  return ws.summary
    ? `${p.reported}: ${new Date(ws.summary.updatedAt).toLocaleString()} · ${ws.summary.stand}`
    : p.noReport
}

function rowProgress(ws) {
  const run = ws.id === state.selectedId ? state.pipelineRun : rowPipelineById.get(ws.id)
  const summary = summarizeRun(run)
  const stagePart = summary.currentStage ? `${t.pipelines.title}: ${summary.currentStage.name}` : ''
  return [currentStep(ws), lastReport(ws), stagePart].filter(Boolean).join(' · ')
}

/** True when a task or decision changed after the coordinator last reported. */
function summaryOutdated(ws) {
  const reportedAt = ws.summary?.updatedAt ?? 0
  return (
    ws.todos.some((todo) => todo.updatedAt > reportedAt) ||
    ws.decisions.some(
      (decision) => Math.max(decision.requestedAt ?? 0, decision.answeredAt ?? 0) > reportedAt
    )
  )
}

/** A question saved for the owner that no inbox holds yet reads as not sent, with why. */
function unsentStatus(decision) {
  const p = t.progress
  if (decision.state !== 'waiting-on-you' || decision.approvalId || !decision.submitOperationId) {
    return null
  }
  return decision.unsentReason ? `${p.unsent} (${p[decision.unsentReason]})` : p.unsent
}

/** Who a consultation waits on; null for every other decision. */
function domainOwnerStatus(decision) {
  return decision.consultation && decision.state === 'awaiting-liaison'
    ? t.progress.awaitingDomainOwner.replace('{domain}', decision.consultation.domain)
    : null
}

function decisionStatus(decision) {
  return domainOwnerStatus(decision) ?? unsentStatus(decision) ?? t.progress[decision.state]
}

/** A question can go on to list details that don't fit a one-line summary. */
function questionTitle(decision) {
  return decision.question.split('\n', 1)[0]
}

/** The reported next step while it is current, otherwise the next step the tasks and decisions show. */
function nextStep(ws, pending) {
  const p = t.progress
  if (ws.summary?.next && !summaryOutdated(ws)) {
    return ws.summary.next
  }
  const decision = pending[0]
  if (decision) {
    return `${decisionStatus(decision)}: ${questionTitle(decision)}`
  }
  return (
    ws.todos.find((todo) => todo.state === 'in-progress')?.text ||
    ws.todos.find((todo) => todo.state === 'open')?.text ||
    p.noNext
  )
}

function renderPipelinePicker({ label, definitions, value, inferredKind, allowNone, onChange }) {
  const optionFor = function (def) {
    const isDefault = inferredKind ? (def.defaultFor || []).includes(inferredKind) : false
    const suffix = isDefault ? ` (${fmt(t.pipelines.defaultFor, { kind: inferredKind })})` : ''
    return el('option', { value: def.id, text: `${def.name}${suffix}` })
  }
  const options = definitions.map(optionFor)
  if (allowNone) {
    options.push(el('option', { value: NONE_PIPELINE_OPTION, text: t.pipelines.none }))
  }
  const select = el(
    'select',
    {
      className: 'ws-input ws-select',
      'aria-label': label,
      onChange: function (event) {
        onChange(event.target.value)
      }
    },
    options
  )
  select.value = value
  const selected =
    definitions.find(function (d) {
      return d.id === value
    }) || null
  const preview = selected
    ? el('p', {
        className: 'ws-meta ws-pipeline-preview',
        text: (selected.stages || [])
          .map(function (s) {
            return s.name
          })
          .join(' → ')
      })
    : el('p', { className: 'ws-meta', text: t.pipelines.noPipelineHint })
  return el('div', { className: 'ws-pipeline-picker' }, [
    el('label', { className: 'ws-meta', text: label }),
    select,
    preview
  ])
}

function renderStartAtSelect(label, definition, value, onChange) {
  const stageFor = function (stage) {
    return el('option', { value: stage.id, text: stage.name })
  }
  const select = el(
    'select',
    {
      className: 'ws-input ws-select',
      'aria-label': label,
      onChange: function (event) {
        onChange(event.target.value)
      }
    },
    (definition ? definition.stages || [] : []).map(stageFor)
  )
  select.value = value
  return el('div', { className: 'ws-pipeline-picker' }, [
    el('label', { className: 'ws-meta', text: label }),
    select
  ])
}

function renderPipelineStage(stage, isCurrent) {
  const p = t.pipelines
  const rows = []
  const meta = [
    `${p.gate}: ${stage.gate}`,
    fmt(p.round, { round: Math.max(1, stage.round) }),
    fmt(p.attempts, { count: stage.attempts })
  ].join(' · ')
  rows.push(el('strong', { text: stage.name }))
  rows.push(el('span', { text: meta }))
  const showsHandoff = Boolean(state.openHandoffs[stage.id])
  if (stage.handoffNote) {
    rows.push(
      el('button', {
        type: 'button',
        text: showsHandoff ? p.hideHandoff : p.showHandoff,
        'aria-expanded': String(showsHandoff),
        onClick: function () {
          state.openHandoffs[stage.id] = !showsHandoff
          render()
        }
      })
    )
    if (showsHandoff) {
      rows.push(el('p', { className: 'ws-handoff', text: stage.handoffNote }))
    }
  } else {
    rows.push(el('span', { className: 'ws-meta', text: p.noHandoff }))
  }
  if (stage.pendingDecisions ? stage.pendingDecisions.length : 0) {
    rows.push(
      el('p', {
        className: 'ws-wait',
        text: `${p.pendingDecisions}: ${stage.pendingDecisions.join('; ')}`
      })
    )
  }
  if (stage.checks ? stage.checks.length : 0) {
    rows.push(el('p', { className: 'ws-meta', text: `${p.checks}: ${stage.checks.join(' · ')}` }))
  }
  const outputKeys = Object.keys(stage.outputs || {})
  if (outputKeys.length) {
    rows.push(
      el(
        'ul',
        { className: 'ws-outputs' },
        outputKeys.map(function (key) {
          return el('li', { className: 'ws-literal', text: `${key}: ${stage.outputs[key]}` })
        })
      )
    )
  }
  const liveSessions = (stage.sessions || []).filter(function (s) {
    return s.endedAt === null
  })
  if (liveSessions.length) {
    rows.push(
      el('p', {
        className: 'ws-meta',
        text: liveSessions
          .map(function (s) {
            return `${s.role} · ${s.sessionId}`
          })
          .join(' · ')
      })
    )
  }
  return el(
    'li',
    {
      className: isCurrent ? 'ws-stage ws-stage-current' : 'ws-stage',
      'aria-current': isCurrent ? 'step' : null
    },
    rows
  )
}

function renderCurrentStageControls(ws, run, stage) {
  const p = t.pipelines
  if (!stage) {
    return null
  }
  const liveWork = (stage.sessions || []).find((session) => session.endedAt === null)
  const interactiveSession = stage.interactive
    ? (stage.sessions || []).findLast(
        (session) => session.role === 'work' && session.endedAt === null
      ) ||
      liveWork ||
      null
    : null
  const canControl = state.canControl
  const disabled = state.pipelinePending ? { disabled: '' } : {}
  const children = []
  if (stage.interactive) {
    children.push(el('p', { className: 'ws-meta', text: p.interactiveWaiting }))
    if (interactiveSession) {
      children.push(
        el('div', { className: 'ws-row ws-pipeline-actions' }, [
          el('button', {
            type: 'button',
            text: p.openSession,
            'aria-label': `${p.openSession}: ${interactiveSession.sessionId}`,
            onClick: function () {
              void openInteractiveSession(interactiveSession)
            }
          }),
          el('span', { className: 'ws-meta ws-literal', text: interactiveSession.sessionId })
        ])
      )
    }
  }
  if (canControl) {
    const note = state.handoffDraft
    const textarea = el(
      'textarea',
      {
        className: 'ws-input ws-textarea',
        'aria-label': p.advanceNoteLabel,
        placeholder: p.advanceNotePlaceholder,
        rows: '3'
      },
      []
    )
    textarea.value = note
    textarea.addEventListener('input', function (event) {
      state.handoffDraft = event.target.value
    })
    children.push(textarea)
    children.push(
      el('button', {
        type: 'button',
        text: state.pipelinePending ? p.advancing : p.askAdvance,
        ...disabled,
        onClick: async function () {
          const res = await pipelineControl(
            ws,
            {
              controlAction: 'advance',
              stageId: stage.id,
              runId: run.runId,
              expectedRevision: run.revision,
              handoffNote: state.handoffDraft.trim() || undefined
            },
            `advance:${stage.id}`
          )
          if (res ? res.ok : false) {
            state.handoffDraft = ''
            await loadData()
          } else {
            render()
          }
        }
      })
    )
  }
  return children.length ? el('div', { className: 'ws-current-stage' }, children) : null
}

function renderPipelineApplyForm(ws, run, summary, isSwitch) {
  const p = t.pipelines
  const definitions = pipelineDefinitions()
  const inferredKind = inferTrackerKind(ws.tracker)
  let definition = null
  if (isSwitch) {
    const picked =
      definitions.find(function (d) {
        return d.id === state.pipelinePick
      }) || null
    const alternative =
      definitions.find(function (d) {
        return d.id !== run.pipelineId
      }) || null
    definition = picked || alternative || definitions[0] || null
  } else {
    definition = resolvePipelineSelection(definitions, state.pipelinePick, inferredKind).definition
  }
  const preview = previewSwitch(definition, run, state.pipelineStartStageId)
  const startStageId = preview.startStage ? preview.startStage.id : ''
  const disabled = state.pipelinePending ? { disabled: '' } : {}
  const children = []
  children.push(
    renderPipelinePicker({
      label: p.title,
      definitions,
      value: definition ? definition.id : NONE_PIPELINE_OPTION,
      inferredKind,
      allowNone: !isSwitch,
      onChange: function (value) {
        state.pipelinePick = value
        state.pipelineStartStageId = undefined
        render()
      }
    })
  )
  if (definition) {
    children.push(
      renderStartAtSelect(p.startAt, definition, startStageId, function (value) {
        state.pipelineStartStageId = value
        render()
      })
    )
  }
  if (isSwitch) {
    if (preview.preservedNames.length) {
      children.push(
        el('p', {
          className: 'ws-meta',
          text: `${p.preserved} ${preview.preservedNames.join(', ')}`
        })
      )
    }
    if (preview.skippedNames.length) {
      children.push(
        el('p', { className: 'ws-meta', text: `${p.skipped} ${preview.skippedNames.join(', ')}` })
      )
    }
    if (preview.missingInputs) {
      children.push(el('p', { className: 'ws-wait', role: 'alert', text: p.missingInputs }))
    }
    const danger = summary.runningSessions > 0 || summary.pendingDecisions.length > 0
    if (danger) {
      children.push(
        el('p', {
          className: 'ws-wait',
          text: fmt(p.runningWarning, {
            sessions: summary.runningSessions,
            decisions: summary.pendingDecisions.length
          })
        })
      )
    }
  }
  const canSubmit = definition ? Boolean(startStageId) : false
  children.push(
    el('button', {
      type: 'button',
      className: 'ws-pipeline-primary',
      text: state.pipelinePending ? p.applying : isSwitch ? p.switchPipeline : p.apply,
      ...(canSubmit ? {} : { disabled: '' }),
      ...disabled,
      onClick: async function () {
        if (!definition) {
          return
        }
        const res = await pipelineControl(
          ws,
          {
            controlAction: isSwitch ? 'switch' : 'apply',
            pipelineId: definition.id,
            startStageId,
            runId: run ? run.runId : undefined,
            expectedRevision: run ? run.revision : undefined
          },
          isSwitch ? 'switch' : 'apply'
        )
        if (res ? res.ok : false) {
          state.pipelinePick = undefined
          state.pipelineStartStageId = undefined
          state.pendingPipelineApply = null
          state.pipelineConfirmStop = false
          await loadData()
        } else {
          render()
        }
      }
    })
  )
  return el('div', { className: 'ws-pipeline-form' }, children)
}

function renderPipelineCard(ws) {
  const p = t.pipelines
  const available = state.pipelineAvailable ? true : Boolean(state.pipelineCatalog.available)
  const run = state.pipelineRun
  const summary = summarizeRun(run)
  const children = []
  children.push(el('h3', { text: run ? `${p.title} · ${run.pipelineName}` : p.title }))
  if (!available) {
    children.push(el('p', { className: 'ws-meta', text: p.unavailable }))
    return el(
      'section',
      { id: 'ws-pipeline', className: 'ws-pipeline', 'aria-label': p.title },
      children
    )
  }
  if (state.pipelineError) {
    children.push(
      el('p', { role: 'alert', className: 'ws-pipeline-error', text: state.pipelineError })
    )
  }
  if (state.pipelineNotice) {
    children.push(el('p', { role: 'status', className: 'ws-meta', text: state.pipelineNotice }))
  }
  if (state.sessionNotice) {
    children.push(el('p', { role: 'alert', className: 'ws-wait', text: state.sessionNotice }))
  }
  if (!state.canControl) {
    children.push(el('p', { className: 'ws-meta', text: p.readOnly }))
  }
  if (!run) {
    children.push(el('p', { text: p.noPipelineRunning }))
    if (state.pendingPipelineApply) {
      children.push(el('p', { className: 'ws-wait', text: p.createdPipelineFailed }))
    }
    if (state.canControl) {
      children.push(renderPipelineApplyForm(ws, null, summary, false))
    }
    return el(
      'section',
      { id: 'ws-pipeline', className: 'ws-pipeline', 'aria-label': p.title },
      children
    )
  }
  const stageLine = summary.currentStage
    ? fmt(p.stageOf, { current: summary.currentIndex + 1, total: summary.totalStages })
    : ''
  const passedLine = fmt(p.passed, { count: summary.passedCount })
  children.push(
    el('p', {
      className: 'ws-meta',
      text: [`${p.title}: ${run.status}`, stageLine, passedLine].filter(Boolean).join(' · ')
    })
  )
  children.push(
    el(
      'ol',
      { className: 'ws-stages' },
      (run.stages || []).map(function (stage) {
        return renderPipelineStage(
          stage,
          summary.currentStage ? stage.id === summary.currentStage.id : false
        )
      })
    )
  )
  const currentControls = renderCurrentStageControls(ws, run, summary.currentStage)
  if (currentControls) {
    children.push(currentControls)
  }
  if (state.canControl) {
    children.push(el('h4', { text: p.changePipeline }))
    children.push(renderPipelineApplyForm(ws, run, summary, true))
    if (run.status === 'running') {
      if (state.pipelineConfirmStop) {
        children.push(el('p', { className: 'ws-wait', role: 'alert', text: p.stopWarning }))
        children.push(
          el('div', { className: 'ws-row ws-pipeline-actions' }, [
            el('button', {
              type: 'button',
              className: 'ws-pipeline-danger',
              text: p.confirmStop,
              ...(state.pipelinePending ? { disabled: '' } : {}),
              onClick: async function () {
                const res = await pipelineControl(
                  ws,
                  {
                    controlAction: 'stop',
                    runId: run.runId,
                    expectedRevision: run.revision
                  },
                  'stop'
                )
                if (res ? res.ok : false) {
                  state.pipelineConfirmStop = false
                  await loadData()
                } else {
                  render()
                }
              }
            }),
            el('button', {
              type: 'button',
              text: p.cancel,
              onClick: function () {
                state.pipelineConfirmStop = false
                render()
              }
            })
          ])
        )
      } else {
        children.push(
          el('button', {
            type: 'button',
            text: p.stopPipeline,
            ...(state.pipelinePending ? { disabled: '' } : {}),
            onClick: function () {
              state.pipelineConfirmStop = true
              render()
            }
          })
        )
      }
    }
  }
  return el(
    'section',
    { id: 'ws-pipeline', className: 'ws-pipeline', 'aria-label': p.title },
    children
  )
}

function renderProgress(ws) {
  const p = t.progress
  const progress = state.progress
  const pending = ws.decisions.filter((decision) => decision.state !== 'settled')
  const facts = [
    [p.issue, ws.tracker ? `${ws.tracker.id} · ${ws.tracker.namespace}` : p.noIssue],
    [p.state, p[ws.status] || ws.status],
    [p.current, currentStep(ws)],
    [p.next, nextStep(ws, pending)]
  ]
  const memberRows = ws.members.map((member) => {
    const live = progress?.members.find((item) => item.memberKey === member.memberKey)
    const review = live?.review
    const sessions = [
      ...ws.sessions,
      ...(progress?.sessions.filter(
        (session) =>
          session.agent && !ws.sessions.some((saved) => saved.sessionId === session.sessionId)
      ) ?? [])
    ].filter((session) => session.memberKey === member.memberKey)
    return el('li', { className: 'ws-member' }, [
      el('strong', { text: member.label }),
      el('div', {
        className: 'ws-meta',
        text: `${member.isFolder ? p.folder : p.worktree} · ${member.hostId}`
      }),
      el('div', { className: 'ws-meta ws-literal', text: member.workspaceId }),
      live?.workspace === 'git'
        ? el('div', { text: `${p.branch}: ${live.branch || p.noBranch}` })
        : member.branch
          ? el('div', { text: `${p.recordedBranch}: ${member.branch}` })
          : null,
      live && (live.workspace === 'unavailable' || live.workspace === 'missing')
        ? el('div', { text: `${p.workspace}: ${p[live.workspace]}` })
        : null,
      el('div', {
        text:
          review && 'identity' in review
            ? `${review.identity.provider === 'gitlab' ? 'MR' : 'PR'} #${review.identity.number} · ${p[review.state]} · ${review.identity.repo}`
            : `${p.review}: ${review ? p[review.state] : state.progressStatus === 'loading' ? p.checking : p.unavailable}`
      }),
      ...sessions.map((session) => renderSession(session, progress)),
      sessions.length ? null : el('div', { className: 'ws-meta', text: p.noAgents })
    ])
  })
  const unassignedSessions = ws.sessions.filter(
    (session) => !ws.members.some((member) => member.memberKey === session.memberKey)
  )
  return el('section', { id: 'ws-progress', className: 'ws-progress', 'aria-label': p.title }, [
    el('h2', { text: p.title }),
    el(
      'dl',
      { className: 'ws-facts' },
      facts.flatMap(([label, value]) => [el('dt', { text: label }), el('dd', { text: value })])
    ),
    ws.summary
      ? el('p', {
          className: 'ws-meta',
          text: lastReport(ws)
        })
      : null,
    ws.stopReason ? el('p', { className: 'ws-wait', text: stoppedReason(ws) }) : null,
    ws.summary?.risks ? el('p', { text: `${p.risks}: ${ws.summary.risks}` }) : null,
    pending.length
      ? el('div', { className: 'ws-wait' }, [
          el('h3', { text: p.waiting }),
          el(
            'ul',
            {},
            pending.map((decision) =>
              el('li', {
                text: `${decisionStatus(decision)}: ${questionTitle(decision)}`
              })
            )
          )
        ])
      : null,
    el('h3', { text: p.workspacesAndAgents }),
    el('p', {
      className: 'ws-meta',
      text: progress
        ? `${p.checked}: ${new Date(progress.checkedAt).toLocaleString()}`
        : state.progressStatus === 'loading'
          ? p.checking
          : p.unavailable
    }),
    memberRows.length
      ? el('ul', { className: 'ws-members' }, memberRows)
      : el('p', { text: p.noMembers }),
    ...unassignedSessions.map((session) => renderSession(session, progress))
  ])
}

function renderSession(session, progress) {
  const p = t.progress
  const live = progress?.sessions.find((item) => item.sessionId === session.sessionId)
  const status =
    live?.state ||
    (session.stoppedAt ? 'ended' : state.progressStatus === 'loading' ? 'checking' : 'unavailable')
  return el('div', { className: 'ws-session' }, [
    el('span', {
      text: `${p[session.role]} · ${session.agent}${session.model ? ` / ${session.model}` : ''} · ${status === 'waiting' ? p.sessionWaiting : p[status]}`
    }),
    el('span', { className: 'ws-meta ws-literal', text: session.sessionId }),
    live?.waitingReason ? el('span', { className: 'ws-wait', text: live.waitingReason }) : null
  ])
}

function stoppedReason(ws) {
  if (
    ws.stopReason?.includes('stale_generation') ||
    ws.stopReason?.startsWith('Orchestrator startup was interrupted.')
  ) {
    return 'The agent could not finish starting. Restart agent will check for an old session before trying again.'
  }
  if (ws.stopReason?.includes('initial job was not delivered')) {
    return 'The agent started but did not receive its job. Restart agent will stop the old session and send the saved brief to a new one.'
  }
  return ws.stopReason || 'The workstream stopped.'
}

function canRestartCoordinator(ws) {
  if (ws.status === 'stopped') {
    return true
  }
  if (
    ws.status !== 'active' ||
    (ws.ownerHostId && ws.ownerHostId !== 'local') ||
    ws.orchestratorRestart ||
    !state.progress
  ) {
    return false
  }
  const deadline = startupDeadlines.get(ws.id)
  if (deadline && Date.now() < deadline) {
    return false
  }
  const coordinators = new Set(
    (ws.sessions || [])
      .filter((session) => session.role === 'orchestrator')
      .map((session) => session.sessionId)
  )
  if (ws.orchestratorSessionId) {
    coordinators.add(ws.orchestratorSessionId)
  }
  if (coordinators.size === 0 && ws.lifecycleEpoch === 1) {
    return false
  }
  return [...coordinators].every((sessionId) => {
    const live = state.progress.sessions.find((session) => session.sessionId === sessionId)
    return live?.state === 'ended' || live?.state === 'missing'
  })
}

function workstreamStatusText(ws) {
  if (pendingActions.get(`${state.projectKey}:${ws.id}`) === 'workstream.restart') {
    return t.restarting
  }
  if (ws.status === 'stopped') {
    return `Stopped · ${stoppedReason(ws)}`
  }
  if (ws.id === state.selectedId && state.progress?.agentsIdle) {
    return `Active · ${t.progress.noAgentsWorking}`
  }
  if (ws.orchestratorSessionId) {
    return 'Active · Orchestrator session started.'
  }
  const deadline = startupDeadlines.get(ws.id)
  if (!deadline) {
    return 'Active · No orchestrator session.'
  }
  return Date.now() < deadline
    ? 'Active · Orchestrator startup pending.'
    : "Active · The orchestrator hasn't started. Refresh to check again."
}

function scheduleStatusRefresh() {
  clearTimeout(statusRefreshTimer)
  const version = ++statusRefreshVersion
  const selected = state.active.find((ws) => ws.id === state.selectedId)
  if (state.tab !== 'active' || selected?.status !== 'active' || selected.orchestratorSessionId) {
    if (selected && (selected.status !== 'active' || selected.orchestratorSessionId)) {
      startupDeadlines.delete(selected.id)
    }
    return
  }
  const deadline = startupDeadlines.get(selected.id)
  if (!deadline || Date.now() >= deadline) {
    const status = rootEl.querySelector('[data-workstream-status]')
    if (status?.getAttribute('data-workstream-status') === selected.id) {
      status.textContent = workstreamStatusText(selected)
    }
    return
  }
  const projectKey = state.projectKey
  statusRefreshTimer = setTimeout(
    async () => {
      const sequence = loadSequence
      const progressVersion = nextProgressVersion(selected.id)
      try {
        const data = await invoke('panel.read', {
          projectKey,
          view: 'detail',
          workstreamId: selected.id
        })
        if (
          sequence !== loadSequence ||
          progressVersion !== progressVersions.get(selected.id) ||
          projectKey !== state.projectKey ||
          !data.workstream
        ) {
          return
        }
        if (!state.active.some((ws) => ws.id === selected.id)) {
          return
        }
        applyDetail(data, selected.id)
      } catch (error) {
        if (version === statusRefreshVersion) {
          statusEl.textContent = `Could not refresh workstream: ${error instanceof Error ? error.message : String(error)}`
        }
      }
      if (version === statusRefreshVersion) {
        scheduleStatusRefresh()
      }
    },
    Math.min(1000, deadline - Date.now())
  )
}

function renderActiveTab() {
  const createCard = el('div', { className: 'ws-card ws-create' }, [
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
    state.pipelineCatalog.available
      ? renderPipelinePicker({
          label: t.pipelines.title,
          definitions: pipelineDefinitions(),
          value: resolvePipelineSelection(pipelineDefinitions(), state.draftPipelinePicked, null)
            .value,
          inferredKind: null,
          allowNone: true,
          onChange: function (value) {
            state.draftPipelinePicked = value
            render()
          }
        })
      : null,
    el('button', {
      type: 'button',
      text: t.create,
      onClick: async (event) => {
        if (!state.draftName.trim()) {
          return
        }
        const button = event.currentTarget
        button.disabled = true
        creating = true
        if (!state.createOperationId) {
          state.createOperationId = randomId('create_')
        }
        const pipelineSelection = resolvePipelineSelection(
          pipelineDefinitions(),
          state.draftPipelinePicked,
          null
        )
        const pipelineId = pipelineSelection.definition ? pipelineSelection.definition.id : null
        if (pipelineId) {
          if (!state.createPipelineOperationId) {
            state.createPipelineOperationId = randomId('pipeline_create_')
          }
        }
        try {
          const res = await invoke('panel.action', {
            projectKey: state.projectKey,
            action: 'workstream.create',
            payload: {
              name: state.draftName.trim(),
              goal: state.draftGoal.trim(),
              operationId: state.createOperationId,
              pipelineId: pipelineId || undefined,
              pipelineOperationId: pipelineId ? state.createPipelineOperationId : undefined
            }
          })
          creating = false
          if (res.status === 'created') {
            state.selectedId = res.workstream.id
            if (
              res.workstream.status === 'active' &&
              res.workstream.homeWorkspaceId &&
              !res.workstream.orchestratorSessionId
            ) {
              startupDeadlines.set(res.workstream.id, Date.now() + STARTUP_REFRESH_MS)
            }
            state.draftName = ''
            state.draftGoal = ''
            state.createOperationId = ''
            state.draftPipelinePicked = undefined
            if (res.pipeline) {
              if (res.pipeline.ok) {
                state.createPipelineOperationId = ''
                state.pendingPipelineApply = null
              } else {
                state.pendingPipelineApply = { pipelineId }
                state.pipelinePick = pipelineId
                state.pipelineError = res.pipeline.message || t.pipelines.createdPipelineFailed
                if (state.createPipelineOperationId) {
                  state.pipelineOps.apply = state.createPipelineOperationId
                }
                state.createPipelineOperationId = ''
              }
            } else {
              state.createPipelineOperationId = ''
            }
            await loadData()
          } else {
            state.createOperationId = ''
            state.createPipelineOperationId = ''
            statusEl.textContent = res.reason || 'The workstream could not be created.'
          }
        } catch (error) {
          // Keep createOperationId: a retry replays the same create instead of duplicating it.
          statusEl.textContent = `Could not create workstream: ${error instanceof Error ? error.message : String(error)}`
        } finally {
          creating = false
          button.disabled = false
        }
      }
    })
  ])

  const listCard = el('div', { className: 'ws-card ws-list' }, [
    el('strong', { text: `${t.active} (${state.active.length})` }),
    ...(state.active.length
      ? state.active.map((ws) =>
          el(
            'button',
            {
              type: 'button',
              'aria-pressed': String(state.selectedId === ws.id),
              onClick: () => {
                state.selectedId = ws.id
                state.closePreview = null
                state.progress = null
                state.progressStatus = 'loading'
                state.pipelineRun = null
                state.pipelineAvailable = false
                resetPipelineDrafts()
                render()
                void loadProgress()
              }
            },
            [
              el('strong', { text: ws.name }),
              el('span', {
                className: 'ws-meta',
                text: `${ws.tracker?.id || t.progress.noIssue} · ${t.progress[ws.status] || ws.status}`
              }),
              el('span', {
                id: `ws-current-${ws.id}`,
                className: 'ws-meta',
                text: rowProgress(ws)
              }),
              ws.decisions.some((decision) => decision.state !== 'settled')
                ? el('span', { className: 'ws-wait', text: t.progress.waiting })
                : null
            ]
          )
        )
      : [el('p', { text: t.noActive })])
  ])

  const selected = state.active.find((ws) => ws.id === state.selectedId)
  const detailCol = selected
    ? renderDetail(selected)
    : el('div', { className: 'ws-card' }, [el('p', { text: t.noActive })])

  return selected
    ? el('div', { className: 'ws-grid ws-grid-active' }, [listCard, detailCol, createCard])
    : el('div', { className: 'ws-grid' }, [createCard, listCard])
}

function renderDetail(ws) {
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

  const actionKey = `${state.projectKey}:${ws.id}`
  const disabled = pendingActions.has(actionKey) ? { disabled: '' } : {}
  const closeSection = state.closePreview
    ? el('section', { 'aria-label': t.closePreview }, [
        el('strong', { text: `${t.closePreview} (${state.closePreview.members.length} members)` }),
        ...state.closePreview.members.map((m) =>
          el('div', { text: `${m.label} (${m.kind}): ${m.safetyReason}` })
        ),
        el('button', {
          type: 'button',
          text: t.confirmClose,
          ...disabled,
          onClick: () =>
            workstreamAction(
              ws,
              'close.commit',
              {
                previewId: state.closePreview.previewId,
                removeMemberKeys: state.closePreview.members
                  .filter((m) => m.preselectedRemove)
                  .map((m) => m.memberKey)
              },
              async () => {
                state.closePreview = null
                await loadData()
              }
            )
        })
      ])
    : null

  return el('div', { className: 'ws-card ws-detail' }, [
    el('div', { className: 'ws-row' }, [
      el('strong', { text: `${ws.name} (r${ws.revision} · epoch ${ws.lifecycleEpoch})` }),
      el('button', {
        type: 'button',
        text: ws.liaisonSessionId ? t.liaisonOn : t.liaisonOff,
        ...disabled,
        onClick: () =>
          workstreamAction(ws, 'liaison.toggle', { enabled: !ws.liaisonSessionId }, () =>
            loadData()
          )
      }),
      canRestartCoordinator(ws)
        ? el('button', {
            type: 'button',
            className: 'ws-restart',
            id: 'ws-restart',
            text: t.restart,
            ...disabled,
            onClick: () =>
              workstreamAction(
                ws,
                'workstream.restart',
                { expectedRevision: ws.revision },
                async () => {
                  state.closePreview = null
                  await loadData()
                }
              )
          })
        : null,
      el('button', {
        type: 'button',
        text: t.closePreview,
        ...disabled,
        onClick: () =>
          workstreamAction(ws, 'close.preview', {}, (res) => {
            state.closePreview = res.preview
          })
      })
    ]),
    actionErrors.has(actionKey)
      ? el('p', { role: 'alert', text: actionErrors.get(actionKey) })
      : null,
    closeSection,
    ws.status === 'active' && ws.ownerHostId && ws.ownerHostId !== 'local'
      ? el('p', {
          text: 'To restart this workstream, open Workstreams on its owning host. If that host is unavailable, use Safe close preview to archive it and create a new workstream with the saved brief.'
        })
      : null,
    renderProgress(ws),
    renderPipelineCard(ws),
    el('p', { text: ws.goal || 'No goal specified.' }),
    el('p', {
      role: 'status',
      'data-workstream-status': ws.id,
      text: workstreamStatusText(ws)
    }),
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
    ),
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
    ...ws.rules.map((r) => el('div', { text: `• ${r.text}` })),
    linkedResources.show(state.projectKey, ws.id)
  ])
}

function savedAnswer(decision) {
  const option = decision.options.find((entry) => entry.id === decision.answerOptionId)
  return option?.label ?? decision.answerOptionId ?? decision.answerText
}

/** What became of an approved close that hasn't archived the workstream; null for other decisions. */
function unfinishedClose(decision) {
  const { status, reason, run } = decision.closeRequest ?? {}
  const outcome = t.closeRequest[status ?? run?.state]
  return outcome ? [outcome, reason ?? run?.reason].filter(Boolean).join(' ') : null
}

function approveButton(ws, dec) {
  return el('button', {
    type: 'button',
    text: 'Approve',
    onClick: async () => {
      const noticeKey = `${ws.id}:${dec.id}`
      answerNotices.delete(noticeKey)
      const result = await invoke('panel.action', {
        projectKey: state.projectKey,
        action: 'decision.answer',
        payload: {
          workstreamId: ws.id,
          decisionId: dec.id,
          optionId: dec.options[0]?.id ?? null,
          // Ownership keeps an answer's text as a constraint on the work.
          text: dec.consultation ? null : 'Approved'
        }
      })
      await loadData()
      if (result.ok === false) {
        noteUnusedAnswer(noticeKey, dec.id, result.reason)
      }
    }
  })
}

/** Says why a click changed nothing, from the question as it was just reloaded. */
function noteUnusedAnswer(key, decisionId, reason) {
  const saved = state.active.flatMap((ws) => ws.decisions).find((dec) => dec.id === decisionId)
  const why = saved?.state === 'settled' ? `${t.savedAnswer} ${savedAnswer(saved)}` : reason
  answerNotices.set(key, `${t.answerNotUsed} ${why}`)
  render()
}

function renderDecisionsTab() {
  const allDecisions = state.active.flatMap((ws) => ws.decisions.map((dec) => ({ ws, dec })))
  return el('div', { className: 'ws-card' }, [
    el('strong', { text: `${t.decisions} (${allDecisions.length})` }),
    ...(allDecisions.length
      ? allDecisions.map(({ ws, dec }) =>
          el('div', { className: 'ws-row' }, [
            el('span', {
              className: 'ws-question',
              text: `[${domainOwnerStatus(dec) ?? unsentStatus(dec) ?? dec.state}] ${ws.name}: ${dec.question}`
            }),
            dec.state !== 'settled'
              ? dec.closeRequest
                ? el('p', { className: 'ws-meta', text: t.closeRequest.answerInNeedsYou })
                : approveButton(ws, dec)
              : el('span', {
                  text: [`Settled by ${dec.answeredBy ?? 'owner'}`, savedAnswer(dec)]
                    .filter(Boolean)
                    .join(': ')
                }),
            unfinishedClose(dec)
              ? el('p', { className: 'ws-meta', text: unfinishedClose(dec) })
              : null,
            answerNotices.has(`${ws.id}:${dec.id}`)
              ? el('p', { role: 'alert', text: answerNotices.get(`${ws.id}:${dec.id}`) })
              : null
          ])
        )
      : [el('p', { text: 'No decisions recorded.' })])
  ])
}

function renderArchiveTab() {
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
            el('div', {}, [
              el('strong', { text: `${ws.name} (archived · epoch ${ws.lifecycleEpoch})` }),
              ws.activity?.findLast((activity) => activity.payload?.completion)
                ? el('p', {
                    text: ws.activity.findLast((activity) => activity.payload?.completion).summary
                  })
                : null,
              el('p', { className: 'ws-meta', text: lastReport(ws) }),
              ws.summary?.next ? el('p', { text: `${t.progress.next}: ${ws.summary.next}` }) : null,
              ws.summary?.risks
                ? el('p', { text: `${t.progress.risks}: ${ws.summary.risks}` })
                : null,
              state.archiveShownId === ws.id ? linkedResources.show(state.projectKey, ws.id) : null
            ]),
            el('button', {
              type: 'button',
              text: t.resources.title,
              'aria-label': `${t.resources.title}: ${ws.name}`,
              'aria-expanded': String(state.archiveShownId === ws.id),
              onClick: () => {
                state.archiveShownId = state.archiveShownId === ws.id ? null : ws.id
                render()
              }
            }),
            el('button', {
              type: 'button',
              text: t.reopen,
              onClick: async () => {
                await invoke('panel.action', {
                  projectKey: state.projectKey,
                  action: 'workstream.reopen',
                  payload: { workstreamId: ws.id }
                })
                state.tab = 'active'
                state.selectedId = ws.id
                await loadData()
              }
            })
          ])
        )
      : [el('p', { text: t.noArchived })])
  ])
}

function render() {
  const focused = document.activeElement
  const inResources = Boolean(focused) && linkedResources.contains(focused)
  const focusLabel =
    focused && !inResources && rootEl.contains(focused) ? focused.getAttribute('aria-label') : null
  const selectionStart = focused?.selectionStart
  const selectionEnd = focused?.selectionEnd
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
  if (inResources && rootEl.contains(focused)) {
    // The section is the same node, but moving it took the focus away.
    focused.focus({ preventScroll: true })
    if (typeof selectionStart === 'number' && typeof selectionEnd === 'number') {
      focused.setSelectionRange(selectionStart, selectionEnd)
    }
  }
  if (focusLabel) {
    const input = Array.from(rootEl.querySelectorAll('input, textarea, select')).find(
      (node) => node.getAttribute('aria-label') === focusLabel
    )
    input?.focus({ preventScroll: true })
    if (typeof selectionStart === 'number' && typeof selectionEnd === 'number') {
      input?.setSelectionRange(selectionStart, selectionEnd)
    }
  }
  scheduleStatusRefresh()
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
  state.selectedId = null
  void loadData()
})

/** Switches to the target's project when it is granted; otherwise the page opens as it would anyway. */
function applyTarget() {
  if (!target || !projectsLoaded) {
    return false
  }
  if (!state.projects.some((p) => p.key === target.projectKey)) {
    target = null
    targeted = false
    return false
  }
  state.projectKey = target.projectKey
  state.tab = 'active'
  state.selectedId = null
  projectEl.value = state.projectKey
  return true
}

function selectTargetWorkstream() {
  if (!target || target.projectKey !== state.projectKey) {
    return
  }
  const { decisionId, workstreamId } = target
  target = null
  if (workstreamId) {
    if (state.active.some((ws) => ws.id === workstreamId)) {
      state.selectedId = workstreamId
    } else if (state.archived.some((ws) => ws.id === workstreamId)) {
      state.tab = 'archive'
      state.archiveShownId = workstreamId
    }
    return
  }
  const owner = state.active.find((ws) => ws.decisions?.some((dec) => dec.id === decisionId))
  if (owner) {
    state.selectedId = owner.id
  }
}

/** How the host names a record that another plugin opens here. */
const WORKSTREAM_TARGET = 'workstream:'

onPanelSlot(({ slotId, projectKey, resourceId }) => {
  const linked = slotId === 'workstreams-workspace' && resourceId?.startsWith(WORKSTREAM_TARGET)
  if (!projectKey || !resourceId || (!linked && slotId !== 'quirky:approval')) {
    return
  }
  target = linked
    ? { projectKey, workstreamId: resourceId.slice(WORKSTREAM_TARGET.length) }
    : // a reopened question is known to the host by its decision id plus a generation suffix
      { projectKey, decisionId: resourceId.replace(/:g\d+$/, '') }
  targeted = true
  if (applyTarget()) {
    void loadData()
  }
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
  projectsLoaded = true
  applyTarget()
  projectEl.value = state.projectKey
  onPanelShown(() => void refreshInPlace())
  await loadData()
}

void init()
