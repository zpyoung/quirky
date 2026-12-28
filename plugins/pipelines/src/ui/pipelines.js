import {
  captureDestination,
  invoke,
  offerCapture,
  onPanelShown,
  onPanelSlot,
  openAgentSession,
  registerView
} from '@quirky/plugin-sdk/panel'
import {
  definitionProblem,
  followDefinition,
  renderFileEdit,
  renderRevisions,
  renderStaleDraft
} from './definition-changes-view.js'
import { pickLocale } from './locales.js'
import { createLegacyHistory } from './legacy-history.js'
import { renderReplayContent } from './replay-content-view.js'
import { formatCost, renderRequirements, renderRunStage } from './run-detail-view.js'
import { pickRunDetailLocale } from './run-detail-locales.js'
import { deliverRunExport } from './run-export.js'
import { runHistoryKey, runHistoryPager } from './run-history-paging.js'
import { followRunRecovery, isAccessLost } from './run-recovery-follow.js'
import { createStageCopies } from './stage-exact-copies.js'
import { renderStageHandoffs, usesHandoffs } from './stage-handoff-view.js'
import { renderTestCommands } from './test-commands-view.js'
import { refreshCanvasStage, renderPipelineCanvas } from './pipeline-canvas-view.js'
import {
  peClone,
  peCleanTierOverrides,
  peCreateEmptyStage,
  peIsValidPipelineId,
  peIssuesByStage,
  peNormalizeDefinition,
  peSlugifyPipelineId,
  peUniqueStageId,
  peValidateDefinition
} from './pipeline-editor-model.js'
import { renderStageInspector } from './pipeline-inspector-view.js'
import {
  LV_STARTERS,
  renderNewPipelineDialog,
  renderPipelineMetadata,
  renderTierOverridesEditor
} from './pipeline-library-views.js'

const t = pickLocale(navigator.language)
const state = {
  projectKey: '',
  projects: [],
  tab: 'library',
  definitions: [],
  selectedId: null,
  editorMode: 'visual',
  paired: false,
  agentCatalog: null,
  startStageId: '',
  agentPick: null,
  draft: null,
  revisions: [],
  comparison: null,
  libraryError: '',
  runs: [],
  selectedRunId: null,
  selectedRunDetail: null,
  statusFilter: '',
  oneOffOnly: false,
  workstreams: { available: true },
  tierOverrides: {},
  replayContent: null,
  replayDraft: null,
  replayConfirming: false,
  replayFailed: false,
  workspaceId: '',
  scopes: [],
  target: '',
  goal: '',
  preflight: null,
  testCommands: null,
  testCommandDrafts: new Map(),
  busy: false,
  launchError: '',
  historyError: '',
  operationId: null,
  saveTo: null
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
    } else if (v !== undefined && v !== null && (v !== false || k.startsWith('aria-'))) {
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

const legacyHistory = createLegacyHistory({ el, invoke })

const stageCopies = createStageCopies({
  el,
  t,
  language: navigator.language,
  read: (projectKey) => invoke('panel.read', { projectKey, view: 'exact-copies' })
})

let overviewVersion = 0
let runDetailVersion = 0
let testCommandsVersion = 0
let viewTouched = false
let keptPipelineId = null

const runRecovery = followRunRecovery({
  el,
  lang: navigator.language,
  root: viewRoot,
  invoke,
  isOpen: () => state.tab === 'history',
  isBusy: () => state.busy,
  workspaceName,
  render,
  reload: async (runId) => {
    if (runId === state.selectedRunId) {
      await loadRunDetail(runId)
    }
  },
  onLost: closeRun
})

for (const event of ['click', 'input', 'change']) {
  viewRoot.addEventListener(event, () => {
    viewTouched = true
  })
}

function selectedDefinition() {
  return state.definitions.find((d) => d.id === state.selectedId) || null
}

function clearDefinitionView() {
  state.startStageId = ''
  state.agentPick = null
  state.draft = null
  state.yamlImported = null
  state.yamlValidation = null
  state.newPipeline = null
  state.revisions = []
  state.comparison = null
  state.libraryError = ''
}

async function loadOverview() {
  if (!state.projectKey) {
    return
  }
  const version = ++overviewVersion
  const projectKey = state.projectKey
  statusLine.textContent = 'Loading…'
  const [data, saveTo] = await Promise.all([
    invoke('panel.read', {
      projectKey,
      view: 'overview',
      ...(state.workspaceId ? { workspaceId: state.workspaceId } : {})
    }),
    captureDestination()
  ])
  const preflight = state.workspaceId
    ? await invoke('panel.action', {
        projectKey,
        action: 'oneOff.preflight',
        payload: { workspaceId: state.workspaceId }
      }).catch(() => null)
    : null
  if (version !== overviewVersion || projectKey !== state.projectKey) {
    return
  }
  state.saveTo = saveTo
  state.paired = Boolean(data.paired)
  state.preflight = preflight
  if (data.catalogAvailable && !state.paired) {
    const catalog = await invoke('panel.read', {
      projectKey,
      view: 'agent-catalog',
      ...(state.workspaceId ? { workspaceId: state.workspaceId } : {})
    }).catch(() => null)
    if (version !== overviewVersion || projectKey !== state.projectKey) {
      return
    }
    state.agentCatalog = catalog
  } else {
    state.agentCatalog = data.agentCatalog || null
  }
  state.scopes = data.scopes || []
  state.definitions = data.definitions || []
  state.runs = data.runs?.runs || []
  state.runsCursor = data.runs?.cursor ?? null
  state.workstreams = data.workstreams || { available: false }
  if (state.tierProject !== projectKey) {
    state.tierProject = projectKey
    state.tierDraft = null
    state.tierError = ''
  }
  state.tierOverrides = data.tierOverrides || {}
  state.replayContent = data.replayContent || null
  if (!selectedDefinition() && state.definitions.length > 0) {
    const initial =
      state.definitions.find((d) => d.id === keptPipelineId) ||
      (state.workspaceId && state.definitions.find((d) => d.id === 'feature')) ||
      state.definitions[0]
    state.selectedId = initial.id
  }
  if (state.comparison && state.comparison.from !== selectedDefinition()?.revision) {
    state.comparison = null
  }
  banner.hidden = Boolean(state.workstreams.available)
  banner.textContent = state.workstreams.available ? '' : t.workstreamsUnavailable
  statusLine.textContent = `${state.definitions.length} definitions · ${state.runs.length} runs`
  render()
  void loadTestCommands()
  if (state.definitions.some(usesHandoffs)) {
    void stageCopies.load(projectKey)
  }
}

function testCommandsView() {
  return renderTestCommands({
    el,
    t,
    preview: state.testCommands,
    busy: state.busy,
    drafts: state.testCommandDrafts,
    onSave: saveTestCommand
  })
}

// Only this part is redrawn: the answer can arrive while the owner types in the same form.
function showTestCommands(testCommands) {
  state.testCommands = testCommands
  const view = testCommandsView()
  viewRoot.querySelector('.test-commands-slot')?.replaceChildren(...(view ? [view] : []))
}

async function loadTestCommands() {
  const version = ++testCommandsVersion
  const target = state.target === WORKSPACE_TARGET ? state.workspaceId : state.target
  if (!state.selectedId || !target || !state.workstreams.available) {
    showTestCommands(null)
    return
  }
  showTestCommands({ status: 'loading' })
  const next = await invoke('panel.read', {
    projectKey: state.projectKey,
    view: 'test-commands',
    id: state.selectedId,
    ...(state.target === WORKSPACE_TARGET ? { workspaceId: target } : { scopeId: target })
  }).then(
    (result) => ({ status: 'ready', checks: result.checks || [] }),
    () => ({ status: 'failed' })
  )
  if (version === testCommandsVersion) {
    showTestCommands(next)
  }
}

async function saveTestCommand(payload) {
  if (state.busy) {
    return
  }
  state.busy = true
  render()
  try {
    await invoke('panel.action', {
      projectKey: state.projectKey,
      action: 'settings.saveTestCommand',
      payload
    })
    state.busy = false
    state.testCommandDrafts.delete(payload.repoKey)
    render()
    await loadTestCommands()
  } catch {
    state.busy = false
    state.testCommands = { ...state.testCommands, saveFailed: true }
    render()
  }
  void openPendingSlot()
}

async function changeReplayContent(payload) {
  if (state.busy) {
    return
  }
  const { projectKey } = state
  state.busy = true
  state.replayFailed = false
  render()
  try {
    state.replayContent = await invoke('panel.action', {
      projectKey,
      action: 'settings.changeReplayContent',
      payload
    })
    if (payload.change === 'settings') {
      state.replayDraft = null
    }
  } catch {
    state.replayFailed = true
  }
  state.replayConfirming = false
  state.busy = false
  render()
  void openPendingSlot()
}

async function loadRevisions() {
  const id = state.selectedId
  const res = await invoke('panel.read', { projectKey: state.projectKey, view: 'revisions', id })
  if (id === state.selectedId) {
    state.revisions = res.revisions || []
    render()
  }
}

async function compareWith(kind, request, read) {
  const selected = selectedDefinition()
  const { projectKey } = state
  state.libraryError = ''
  try {
    const res = await invoke('panel.read', { projectKey, id: selected.id, ...request })
    if (projectKey !== state.projectKey || selected.id !== state.selectedId) {
      return
    }
    const found = read(res)
    state.comparison = found ? { kind, from: selected.revision, ...found } : null
    if (!found) {
      await loadOverview()
    }
  } catch (error) {
    state.libraryError = definitionProblem(t, error)
  }
  render()
}

async function changeDefinition(action, payload) {
  if (state.busy) {
    return null
  }
  let saved = null
  const { projectKey } = state
  const showRevisions = state.revisions.length > 0
  state.busy = true
  state.libraryError = ''
  render()
  try {
    saved = await invoke('panel.action', { projectKey, action, payload })
    state.selectedId = saved.id
    if (action === 'definition.saveDefinition' || state.draft?.text === saved.rawYaml) {
      state.draft = null
    }
  } catch (error) {
    state.libraryError = definitionProblem(t, error)
  }
  state.comparison = null
  try {
    await loadOverview()
    if (showRevisions) {
      await loadRevisions()
    }
  } catch {
    state.libraryError ||= t.definitionFailed
  } finally {
    state.busy = false
    render()
    void openPendingSlot()
  }
  return saved
}

async function loadRunDetail(runId) {
  const version = ++runDetailVersion
  const projectKey = state.projectKey
  const isCurrent = () =>
    version === runDetailVersion && projectKey === state.projectKey && runId === state.selectedRunId
  if (runId !== state.selectedRunId) {
    state.historyError = ''
  }
  state.selectedRunId = runId
  let detail
  try {
    detail = await invoke('panel.read', { projectKey, view: 'run-detail', runId })
  } catch (error) {
    if (!isCurrent()) {
      return
    }
    if (isAccessLost(error)) {
      closeRun(runRecovery.noAccessText)
      return
    }
    if (!state.selectedRunDetail) {
      throw error
    }
    state.selectedRunId = state.selectedRunDetail.run.runId
    runRecovery.markStale()
    render()
    return
  }
  if (!isCurrent()) {
    return
  }
  state.selectedRunDetail = detail
  runRecovery.accept({
    projectKey,
    runId,
    recovery: detail.recovery,
    stopBlock: detail.stopBlock,
    stageName: (stageId) =>
      detail.stages.find((stage) => stage.stageId === stageId)?.name ?? stageId
  })
  runRecovery.keepFocus(render)
}

function clearRun() {
  runRecovery.clear()
  state.selectedRunId = null
  state.selectedRunDetail = null
  state.historyError = ''
}

function closeRun(reason) {
  clearRun()
  state.runs = []
  state.historyError = reason
  render()
}

function workspaceName(workspaceId = state.workspaceId) {
  // a folder's ID holds no name, and a paired device gets no path.
  const name = workspaceId?.startsWith('folder:')
    ? null
    : workspaceId?.split('::').at(-1)?.split('/').findLast(Boolean)
  if (name && !name.includes('[redacted-path]')) {
    return name
  }
  return state.projects.find((p) => p.key === state.projectKey)?.label || 'Workspace'
}

function actionError(error, fallback) {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('scope_denied')) {
    return 'Quirky could not authorize this action. Reopen Pipelines in the desktop app and try again.'
  }
  if (message.includes('scope_no_coordinator')) {
    return 'No agent is running this workstream, so nobody would work on the pipeline. Open it in Workstreams, press Restart agent, then press Run pipeline again. If you just created it, wait a moment and try again.'
  }
  if (message.includes('scope_acquire_refused:already_leased')) {
    return 'This workstream could not be reserved. Refresh and check whether a pipeline is already running.'
  }
  if (message.includes('scope_acquire_refused:')) {
    return 'This workstream could not be reserved right now. Refresh and try again.'
  }
  if (message.includes('pipeline_already_active')) {
    return 'A pipeline is already running on this workstream. Open Run History to see it.'
  }
  const sentence = /(A pipeline cannot span .*|This workstream has a workspace .*)$/s.exec(message)
  if (sentence) {
    return sentence[1]
  }
  if (message.includes('pipeline_invalid_or_not_found')) {
    return 'This pipeline is unavailable. Refresh and choose a valid pipeline.'
  }
  return fallback
}

const WORKSPACE_TARGET = 'workspace'

function workspaceBlock(selected) {
  const preflight = state.preflight
  if (!preflight) {
    return `Quirky couldn't check ${workspaceName()}. Press Refresh and try again.`
  }
  if (preflight.workspaceKind === 'unavailable') {
    return "This workspace can't be reached from here."
  }
  if (preflight.activeRunId) {
    return `A pipeline is already running in ${workspaceName()}. Open Run History to see it.`
  }
  const entry = preflight.pipelines?.find((p) => p.id === selected.id)
  if (entry?.blockedReason === 'needs-git') {
    return `${selected.name} needs a git worktree, and ${workspaceName()} is a folder. Choose another pipeline.`
  }
  if (entry && !entry.available) {
    return `${selected.name} can't run here. Choose another pipeline.`
  }
  return ''
}

function oneOffRefusal(result) {
  if (result.code === 'one_off_run_active') {
    return `A pipeline is already running in ${workspaceName()}. Open Run History to see it.`
  }
  if (result.code === 'operation_input_changed') {
    return t.startInputChanged
  }
  if (result.code === 'one_off_goal_required') {
    return 'Say what you want done, then press Run pipeline.'
  }
  return result.reason || 'The pipeline did not start. Refresh and try again.'
}

function renderLaunch(selected) {
  const onWorkspace = Boolean(state.workspaceId) && state.target === WORKSPACE_TARGET
  const target = el('select', { 'aria-label': 'Run on', disabled: state.busy || undefined }, [
    state.workspaceId
      ? el('option', { value: WORKSPACE_TARGET, text: workspaceName() })
      : el('option', { value: '', text: 'Choose a workstream' }),
    ...state.scopes.map((scope) => el('option', { value: scope.scopeId, text: scope.name }))
  ])
  target.value = state.target
  target.addEventListener('change', () => {
    state.target = target.value
    state.agentPick = null
    state.operationId = null
    state.launchError = ''
    render()
    void loadTestCommands()
  })
  const activeRun = state.runs.find(
    (r) => r.scopeId === state.target && r.status === 'running'
  )?.runId
  const blocked = onWorkspace ? workspaceBlock(selected) : ''
  const stages = selected.definition?.stages ?? []
  const startAt = el(
    'select',
    {
      disabled: state.busy || undefined,
      onChange: (event) => {
        state.startStageId = event.target.value
        state.operationId = null
      }
    },
    stages.map((stage, index) =>
      el('option', { value: stage.id, text: `${index + 1}. ${stage.name}` })
    )
  )
  if (state.startStageId && stages.some(({ id }) => id === state.startStageId)) {
    startAt.value = state.startStageId
  } else {
    state.startStageId = ''
  }
  const agents = state.agentCatalog?.agents ?? []
  const agentPicker = el(
    'select',
    {
      disabled: state.busy || undefined,
      onChange: (event) => {
        state.agentPick = event.target.value ? { agent: event.target.value } : null
        state.operationId = null
        render()
      }
    },
    [
      el('option', { value: '', text: 'Host default' }),
      ...agents.map(({ agent }) => el('option', { value: agent, text: agent }))
    ]
  )
  agentPicker.value = state.agentPick?.agent ?? ''
  const options = el(
    'details',
    { open: state.startStageId || state.agentPick ? true : undefined },
    [
      el('summary', { text: 'Run options' }),
      el('label', { text: 'Start at stage' }, [startAt]),
      onWorkspace && agents.length
        ? el('label', { text: 'Agent for stages without a cast' }, [agentPicker])
        : null,
      ...(onWorkspace && state.agentPick
        ? ['model', 'effort'].map((field) =>
            el('label', { text: field === 'model' ? 'Model' : 'Effort' }, [
              el('input', {
                value: state.agentPick[field] || '',
                disabled: state.busy || undefined,
                onInput: (event) => {
                  const value = event.target.value.trim()
                  if (value) {
                    state.agentPick[field] = value
                  } else {
                    delete state.agentPick[field]
                  }
                  state.operationId = null
                }
              })
            ])
          )
        : [])
    ]
  )
  const canStart = () =>
    !state.busy &&
    !state.paired &&
    state.workstreams.available &&
    selected.valid &&
    !selected.archivedAt &&
    (onWorkspace
      ? !blocked && Boolean(state.goal.trim())
      : state.scopes.some((scope) => scope.scopeId === state.target) && !activeRun)
  const goal = el('textarea', {
    rows: 3,
    maxlength: 1500,
    placeholder: onWorkspace ? 'Say what you want done' : 'Add to the workstream brief (optional)',
    required: onWorkspace || undefined,
    'aria-required': onWorkspace ? 'true' : undefined,
    disabled: state.busy || undefined
  })
  goal.value = state.goal
  const submit = el('button', {
    type: 'button',
    className: 'primary-action',
    text: 'Run pipeline',
    disabled: !canStart() || undefined
  })
  goal.addEventListener('input', () => {
    state.goal = goal.value
    submit.disabled = !canStart()
  })
  const form = el(
    'div',
    { className: 'launch-form', role: 'group', 'aria-label': 'Run pipeline' },
    [
      el('label', { text: 'Run on' }, [target]),
      el('label', { text: 'What you want' }, [goal]),
      stages.length && !state.paired ? options : null,
      blocked ? el('p', { text: blocked }) : null,
      ...(onWorkspace && !blocked
        ? (state.preflight.warnings || []).map((warning) => el('p', { text: warning }))
        : []),
      el('div', { className: 'test-commands-slot' }, [testCommandsView()]),
      !state.workspaceId && state.scopes.length === 0
        ? el('p', {
            text: 'Create a workstream with your request in Workstreams, then refresh this page.'
          })
        : null,
      !onWorkspace && activeRun
        ? el('p', { text: 'A pipeline is already running here. Open Run History to inspect it.' })
        : null,
      state.launchError ? el('p', { role: 'alert', text: state.launchError }) : null,
      submit
    ]
  )
  submit.addEventListener('click', async () => {
    if (!canStart()) {
      return
    }
    state.busy = true
    state.launchError = ''
    state.operationId ||= crypto.randomUUID()
    const projectKey = state.projectKey
    render()
    try {
      const result = onWorkspace
        ? await invoke('panel.action', {
            projectKey,
            action: 'oneOff.start',
            payload: {
              operationId: state.operationId,
              pipelineId: selected.id,
              ...(state.startStageId ? { startStageId: state.startStageId } : {}),
              ...(state.agentPick ? { defaultAgent: state.agentPick } : {}),
              workspaceId: state.workspaceId,
              workspaceLabel: workspaceName(),
              goal: state.goal.trim()
            }
          })
        : await invoke('panel.action', {
            projectKey,
            action: 'run.apply',
            payload: {
              operationId: state.operationId,
              pipelineId: selected.id,
              ...(state.startStageId ? { startStageId: state.startStageId } : {}),
              scopeId: state.target,
              ...(state.goal.trim() ? { goal: state.goal.trim() } : {})
            }
          })
      if (result.status === 'refused') {
        state.operationId = null
        if (onWorkspace) {
          state.launchError = oneOffRefusal(result)
          return
        }
        throw new Error(result.reason || 'Pipeline did not start.')
      }
      state.operationId = null
      state.goal = ''
      state.tab = 'history'
      await loadOverview()
      await loadRunDetail(result.run?.runId || result.runId)
    } catch (error) {
      state.launchError = actionError(error, 'The pipeline did not start. Refresh and try again.')
    } finally {
      state.busy = false
      render()
      void openPendingSlot()
    }
  })
  return form
}

// The current controls close over these draft objects until a structural edit rebuilds them.
function updateDraftFields(draft, next) {
  for (const key of Object.keys(draft)) {
    if (!Object.hasOwn(next, key)) {
      delete draft[key]
    }
  }
  for (const [key, value] of Object.entries(next)) {
    const before = draft[key]
    if (before === value) {
      continue
    }
    if (before && value && typeof before === 'object' && typeof value === 'object') {
      updateDraftFields(before, value)
    } else {
      draft[key] = value
    }
  }
}

function renderLibrary() {
  const selected = selectedDefinition()
  const readOnly = Boolean(state.paired)
  const editorKey = selected ? `${state.projectKey}:${selected.id}` : null
  function freshEditor(definition, revision) {
    const norm = definition ? peNormalizeDefinition(definition) : null
    return {
      key: editorKey,
      def: norm ? peNormalizeDefinition(peClone(norm)) : null,
      baseRevision: revision,
      baseSnapshot: JSON.stringify(norm),
      selectedStageId: null,
      tab: 'instructions',
      inspectorOpen: false,
      stale: false,
      fromYamlDraft: false,
      switchError: ''
    }
  }
  if (selected) {
    if (!state.pipelineEditor || state.pipelineEditor.key !== editorKey) {
      state.pipelineEditor = freshEditor(selected.definition, selected.revision)
    } else if (state.pipelineEditor.baseRevision !== selected.revision) {
      const current = state.pipelineEditor
      const savedNorm = selected.definition ? peNormalizeDefinition(selected.definition) : null
      if (JSON.stringify(current.def) === current.baseSnapshot) {
        current.def = savedNorm ? peClone(savedNorm) : null
        current.baseSnapshot = JSON.stringify(savedNorm)
        current.baseRevision = selected.revision
        current.stale = false
        current.fromYamlDraft = false
      } else {
        current.stale = true
      }
    }
  }
  const editor = selected ? state.pipelineEditor : null
  function editorDirty() {
    return Boolean(editor && editor.def) && JSON.stringify(editor.def) !== editor.baseSnapshot
  }
  function applyDefinition(next, rerender = true) {
    if (!editor) {
      return
    }
    editor.switchError = ''
    if (rerender) {
      editor.def = peNormalizeDefinition(next)
      render()
    } else {
      updateDraftFields(editor.def, next)
      refreshValidation()
    }
  }
  let canvasView
  function applyStage(idx, nextStage, rerender = true) {
    const stages = editor.def.stages
    const current = stages[idx]
    const prevId = editor.selectedStageId
    if (nextStage.id !== prevId) {
      editor.selectedStageId = nextStage.id
      for (let i = idx + 1; i < stages.length; i++) {
        const later = stages[i]
        if (later.inputs.some((input) => input.stageId === prevId)) {
          stages[i] = {
            ...later,
            inputs: later.inputs.map((input) =>
              input.stageId === prevId ? { ...input, stageId: nextStage.id } : input
            )
          }
        }
      }
    }
    if (rerender) {
      stages[idx] = nextStage
      render()
    } else {
      const redraw =
        current.name !== nextStage.name ||
        current.id !== nextStage.id ||
        current.cast !== nextStage.cast ||
        current.skill !== nextStage.skill ||
        current.rounds !== nextStage.rounds ||
        current.gate !== nextStage.gate ||
        current.skipConditions !== nextStage.skipConditions
      const previousErrors = editorIssuesByStage.get(current.id)?.length || 0
      updateDraftFields(current, nextStage)
      refreshValidation()
      const errors = editorIssuesByStage.get(current.id) || []
      if (redraw || previousErrors !== errors.length) {
        refreshCanvasStage(canvasView, idx, current, errors)
      }
    }
  }
  function moveStage(index, dir) {
    if (!editor || !editor.def) {
      return
    }
    const target = index + dir
    if (target >= 0 && editor.def.stages.length > target) {
      const stages = [...editor.def.stages]
      const movingStage = stages[index]
      stages[index] = stages[target]
      stages[target] = movingStage
      applyDefinition({ ...editor.def, stages })
    }
  }
  function duplicateStage(index) {
    if (!editor || !editor.def) {
      return
    }
    const source = editor.def.stages[index]
    if (!source) {
      return
    }
    const copyId = peUniqueStageId(`${source.id}-copy`, editor.def.stages)
    const cloned = { ...peClone(source), id: copyId, name: `${source.name || copyId} copy` }
    const stages = [
      ...editor.def.stages.slice(0, index + 1),
      cloned,
      ...editor.def.stages.slice(index + 1)
    ]
    editor.selectedStageId = copyId
    editor.inspectorOpen = true
    applyDefinition({ ...editor.def, stages })
  }
  function deleteStage(index) {
    if (!editor || !editor.def || editor.def.stages.length === 1) {
      return
    }
    const removed = editor.def.stages[index]
    if (removed && removed.id === editor.selectedStageId) {
      editor.selectedStageId = null
      editor.inspectorOpen = false
    }
    applyDefinition({ ...editor.def, stages: editor.def.stages.filter((_, i) => i !== index) })
  }
  async function saveVisual() {
    if (!editor || !editor.def || state.busy || editor.stale || readOnly || selected.archivedAt) {
      return
    }
    const baseRevision = editor.baseRevision
    const keepStage = editor.selectedStageId
    const keepTab = editor.tab
    const keepOpen = editor.inspectorOpen
    const fromYaml = editor.fromYamlDraft
    const saved = await changeDefinition('definition.saveDefinition', {
      definition: editor.def,
      expectedRevision: baseRevision,
      ...(fromYaml && state.draft ? { baseYaml: state.draft.text } : {})
    })
    const now = selectedDefinition()
    const ok = saved ? true : Boolean(now && now.revision !== baseRevision && !state.libraryError)
    if (ok && now) {
      state.pipelineEditor = freshEditor(now.definition, now.revision)
      state.pipelineEditor.selectedStageId = keepStage
      state.pipelineEditor.tab = keepTab
      state.pipelineEditor.inspectorOpen = keepOpen
      if (fromYaml) {
        state.draft = followDefinition(null, now)
      }
    }
    render()
  }
  function discardVisual() {
    if (!editor || !selected) {
      return
    }
    const norm = selected.definition ? peNormalizeDefinition(selected.definition) : null
    editor.def = norm ? peClone(norm) : null
    editor.baseSnapshot = JSON.stringify(norm)
    editor.baseRevision = selected.revision
    editor.stale = false
    editor.fromYamlDraft = false
    editor.switchError = ''
    render()
  }
  const otherDefinitions = state.definitions.filter((d) => d.id !== selected?.id && !d.archivedAt)
  let editorIssuesByStage
  const save = el('button', {
    type: 'button',
    className: 'primary-action',
    text: 'Save',
    onClick: () => void saveVisual()
  })
  const discard = el('button', {
    type: 'button',
    text: 'Discard changes',
    disabled: state.busy,
    onClick: discardVisual
  })
  const problems = el('div', { className: 'notice-banner pipeline-problems', role: 'alert' })
  function refreshValidation() {
    const issues = peValidateDefinition(editor.def, otherDefinitions)
    editorIssuesByStage = peIssuesByStage(issues)
    save.hidden = discard.hidden = !editorDirty()
    save.disabled =
      save.hidden ||
      state.busy ||
      readOnly ||
      editor.stale ||
      issues.length > 0 ||
      Boolean(selected.archivedAt)
    problems.hidden = issues.length === 0
    if (issues.length) {
      problems.replaceChildren(
        el('strong', {
          text: `${selected.id}.yaml has ${issues.length}${issues.length === 1 ? ' error.' : ' errors.'}`
        }),
        el(
          'ul',
          {},
          issues.map((issue) =>
            el('li', {
              text: `${issue.stageId ? `${issue.stageId} · ` : ''}${issue.tab}: ${issue.message}`
            })
          )
        ),
        el('p', {
          text: 'Fix these errors before saving. Running workstreams keep their own copy.'
        })
      )
    } else {
      problems.replaceChildren()
    }
    if (!problems.isConnected || !editor.inspectorOpen) {
      return
    }
    const activeIssues = editorIssuesByStage.get(editor.selectedStageId) || []
    for (const tab of viewRoot.querySelectorAll('.pi-tabs [data-section]')) {
      const invalid = activeIssues.some((issue) => issue.tab === tab.dataset.section)
      if (invalid) {
        tab.setAttribute('data-error', 'true')
        tab.setAttribute('aria-label', `${tab.textContent} has an error`)
      } else {
        tab.removeAttribute('data-error')
        tab.removeAttribute('aria-label')
      }
    }
    const hint = viewRoot.querySelector('.pi-tab .pi-issues')
    if (hint) {
      hint.textContent = activeIssues
        .filter((issue) => issue.tab === editor.tab)
        .map((issue) => issue.message)
        .join(' ')
      hint.hidden = !hint.textContent
    }
  }
  if (editor?.def && state.editorMode === 'visual') {
    refreshValidation()
  }
  if (!state.newPipeline) {
    state.newPipeline = {
      open: false,
      starter: 'feature',
      name: 'Feature copy',
      id: 'feature-copy',
      idEdited: false,
      error: '',
      importedText: null,
      importedName: '',
      importIssues: [],
      importValid: false,
      validatedKey: ''
    }
  }
  const newDraft = state.newPipeline
  function readUserFile(file) {
    if (file && typeof file.text === 'function') {
      return file.text()
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(reader.error || new Error('Could not read that file.'))
      reader.readAsText(file)
    })
  }
  function importKey(id, text) {
    return `${id}\n${text}`
  }
  async function importFileIntoDialog(file) {
    newDraft.error = ''
    try {
      const text = await readUserFile(file)
      newDraft.importedText = text
      newDraft.importedName = file.name || ''
      const match = /^\s*id:\s*([A-Za-z0-9_-]+)/m.exec(text)
      if (match && peIsValidPipelineId(match[1])) {
        newDraft.id = match[1]
        newDraft.idEdited = true
      }
      const res = await invoke('panel.action', {
        projectKey: state.projectKey,
        action: 'definition.validateImport',
        payload: { id: newDraft.id, rawYaml: text }
      })
      newDraft.importIssues = res.issues || []
      newDraft.importValid = newDraft.importIssues.length === 0
      newDraft.validatedKey = importKey(newDraft.id, text)
    } catch (error) {
      newDraft.importedText = null
      newDraft.importValid = false
      newDraft.error = definitionProblem(t, error)
    }
    render()
  }
  async function createFromDialog() {
    if (state.busy || readOnly) {
      return
    }
    newDraft.error = ''
    let action
    let payload
    if (newDraft.importedText) {
      if (
        !newDraft.importValid ||
        newDraft.validatedKey !== importKey(newDraft.id, newDraft.importedText)
      ) {
        newDraft.error = 'Validate the imported YAML before creating.'
        render()
        return
      }
      if (!peIsValidPipelineId(newDraft.id)) {
        newDraft.error =
          'ID must start with a lowercase letter or digit and use only lowercase letters, digits, _ or -.'
        render()
        return
      }
      action = 'definition.import'
      payload = { id: newDraft.id.trim(), rawYaml: newDraft.importedText }
    } else {
      if (!newDraft.name.trim()) {
        newDraft.error = 'Pipeline name is required.'
        render()
        return
      }
      if (!peIsValidPipelineId(newDraft.id.trim())) {
        newDraft.error =
          'ID must start with a lowercase letter or digit and use only lowercase letters, digits, _ or -.'
        render()
        return
      }
      action = 'definition.create'
      payload = { id: newDraft.id.trim(), name: newDraft.name.trim(), starter: newDraft.starter }
    }
    state.busy = true
    render()
    try {
      const saved = await invoke('panel.action', { projectKey: state.projectKey, action, payload })
      newDraft.open = false
      newDraft.importedText = null
      newDraft.importValid = false
      state.selectedId = saved.id
      clearDefinitionView()
      state.pipelineEditor = null
      state.editorMode = 'visual'
      await loadOverview()
    } catch (error) {
      newDraft.error = definitionProblem(t, error)
    } finally {
      state.busy = false
      render()
      void openPendingSlot()
    }
  }
  const sidebar = el('div', { className: 'card' }, [
    el('div', { className: 'row-actions' }, [
      el('button', {
        type: 'button',
        text: t.newPipeline,
        disabled: state.busy || readOnly || undefined,
        onClick: () => {
          Object.assign(newDraft, {
            open: true,
            starter: 'feature',
            name: 'Feature copy',
            id: 'feature-copy',
            idEdited: false,
            error: '',
            importedText: null,
            importedName: '',
            importIssues: [],
            importValid: false,
            validatedKey: ''
          })
          render()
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
          clearDefinitionView()
          state.operationId = null
          render()
          void loadTestCommands()
        },
        disabled: state.busy || undefined,
        text: `${def.name} (r${def.revision})${def.archivedAt ? ' [archived]' : ''}${def.valid ? '' : ' [!]'}`
      })
    )
  ])

  const detailChildren = []
  if (selected) {
    state.draft = followDefinition(state.draft, selected)
    const changes = {
      el,
      t,
      selected,
      busy: state.busy,
      draft: state.draft,
      revisions: state.revisions,
      comparison: state.comparison,
      onCompareFile: () => void compareWith('file', { view: 'external-edit' }, (res) => res.edit),
      onResolveFile: (rawYaml, reviewedFileDigest) =>
        void changeDefinition('definition.saveYaml', {
          id: selected.id,
          rawYaml,
          expectedRevision: selected.revision,
          reviewedFileDigest
        }),
      onKeepDraft: () => {
        state.draft = { ...state.draft, revision: selected.revision, base: selected.rawYaml }
        render()
      },
      onDiscardDraft: () => {
        state.draft = followDefinition(null, selected)
        render()
      },
      onCompare: (revision) =>
        void compareWith(
          'revision',
          { view: 'diff', fromRevision: selected.revision, toRevision: revision },
          (res) => ({ revision, diff: res.diff })
        ),
      onRestore: (targetRevision) =>
        void changeDefinition('definition.restore', {
          id: selected.id,
          targetRevision,
          expectedRevision: selected.revision
        })
    }
    detailChildren.push(
      el('div', { className: 'row-actions' }, [
        el('strong', { text: `${selected.name} · r${selected.revision}` }),
        el('button', {
          type: 'button',
          text: state.editorMode === 'visual' ? 'YAML' : 'Visual',
          onClick: async () => {
            if (state.editorMode === 'visual') {
              if (editorDirty() && editor && editor.def && state.draft) {
                state.busy = true
                render()
                try {
                  const res = await invoke('panel.action', {
                    projectKey: state.projectKey,
                    action: 'definition.previewYaml',
                    payload: { id: selected.id, definition: editor.def, rawYaml: state.draft.text }
                  })
                  if (res && typeof res.rawYaml === 'string') {
                    state.draft = { ...state.draft, text: res.rawYaml }
                    editor.fromYamlDraft = true
                    editor.switchError = ''
                    state.editorMode = 'yaml'
                  } else {
                    editor.switchError =
                      'That change could not be shown in YAML yet. Your visual edits are unchanged.'
                  }
                } catch (error) {
                  editor.switchError = definitionProblem(t, error)
                } finally {
                  state.busy = false
                  render()
                }
                return
              }
              state.editorMode = 'yaml'
              render()
              return
            }
            if (state.draft && state.draft.text !== state.draft.base) {
              state.busy = true
              render()
              try {
                const res = await invoke('panel.action', {
                  projectKey: state.projectKey,
                  action: 'definition.validateImport',
                  payload: { id: selected.id, rawYaml: state.draft.text }
                })
                if (res.definition) {
                  editor.def = peNormalizeDefinition(res.definition)
                  editor.baseRevision = state.draft.revision
                  editor.baseSnapshot = JSON.stringify(
                    selected.definition ? peNormalizeDefinition(selected.definition) : null
                  )
                  editor.fromYamlDraft = true
                  editor.stale = editor.baseRevision !== selected.revision
                  editor.switchError = ''
                  state.editorMode = 'visual'
                } else {
                  editor.switchError =
                    (res.issues || []).map((i) => i.message).join(' ') ||
                    'That YAML cannot be shown as a form yet.'
                }
              } catch (error) {
                editor.switchError = definitionProblem(t, error)
              } finally {
                state.busy = false
                render()
              }
              return
            }
            state.editorMode = 'visual'
            render()
          }
        }),
        ...(state.editorMode === 'visual' && editor?.def ? [save, discard] : []),
        el('button', {
          type: 'button',
          text: t.revisions,
          onClick: () => void loadRevisions()
        }),
        selected.archivedAt
          ? null
          : el('button', {
              type: 'button',
              text: t.archive,
              disabled: state.busy || readOnly || undefined,
              onClick: () =>
                void changeDefinition('definition.archive', {
                  id: selected.id,
                  expectedRevision: selected.revision
                })
            })
      ]),
      state.libraryError ? el('p', { role: 'alert', text: state.libraryError }) : null,
      renderFileEdit(changes),
      renderStaleDraft(changes),
      editor && editor.stale
        ? el('div', { className: 'notice-banner', role: 'status' }, [
            el('p', {
              text: `This pipeline is now at r${selected.revision}. Your unsaved visual edits started from r${editor.baseRevision}.`
            }),
            el('div', { className: 'row-actions' }, [
              el('button', {
                type: 'button',
                text: 'Keep my edits',
                disabled: readOnly || undefined,
                onClick: () => {
                  editor.baseRevision = selected.revision
                  editor.baseSnapshot = JSON.stringify(
                    selected.definition ? peNormalizeDefinition(selected.definition) : null
                  )
                  editor.stale = false
                  render()
                }
              }),
              el('button', { type: 'button', text: 'Discard my edits', onClick: discardVisual })
            ])
          ])
        : null,
      editor && editor.switchError ? el('p', { role: 'alert', text: editor.switchError }) : null,
      readOnly
        ? el('p', {
            className: 'notice-banner',
            role: 'status',
            text: 'Editing is available in Quirky on the computer that hosts this project.'
          })
        : null
    )
    if (state.workstreams.available && !readOnly && !selected.archivedAt) {
      detailChildren.push(renderLaunch(selected))
    }
    if (selected.issues?.length && state.editorMode !== 'visual') {
      detailChildren.push(
        el(
          'ul',
          {},
          selected.issues.map((i) => el('li', { text: `[${i.tab}] ${i.message}` }))
        )
      )
    }
    if (state.editorMode === 'visual') {
      const catalog = state.agentCatalog || { agents: [], skills: [] }
      const editDisabled = state.busy || readOnly || Boolean(selected.archivedAt)
      if (editor && editor.def) {
        const def = editor.def
        const stageIndex = def.stages.findIndex((s) => s.id === editor.selectedStageId)
        canvasView = {
          el,
          stages: def.stages,
          selectedStageId: editor.selectedStageId,
          issuesByStage: editorIssuesByStage,
          busy: state.busy,
          disabled: editDisabled,
          onSelectStage: (stageId, tab) => {
            editor.selectedStageId = stageId
            editor.tab = tab
            editor.inspectorOpen = true
            render()
          },
          onAddStage: () => {
            const fresh = peCreateEmptyStage(def.stages)
            const at = stageIndex !== -1 ? stageIndex + 1 : def.stages.length
            editor.selectedStageId = fresh.id
            editor.tab = 'instructions'
            editor.inspectorOpen = true
            applyDefinition({
              ...def,
              stages: [...def.stages.slice(0, at), fresh, ...def.stages.slice(at)]
            })
          },
          onMoveStage: (dir) => {
            if (stageIndex !== -1) {
              moveStage(stageIndex, dir)
            }
          },
          onRemoveStage: () => {
            if (stageIndex !== -1) {
              deleteStage(stageIndex)
            }
          }
        }
        canvasView.canvas = renderPipelineCanvas(canvasView)
        detailChildren.push(
          problems,
          renderPipelineMetadata({
            el,
            definition: def,
            fileName: `${selected.id}.yaml`,
            disabled: editDisabled,
            onChange: applyDefinition
          }),
          canvasView.canvas
        )
        if (editor.inspectorOpen && stageIndex !== -1) {
          const stage = def.stages[stageIndex]
          detailChildren.push(
            renderStageInspector({
              el,
              stage,
              stageIndex,
              totalStages: def.stages.length,
              earlierStages: def.stages.slice(0, stageIndex),
              issues: editorIssuesByStage.get(stage.id) || [],
              activeTab: editor.tab,
              catalog,
              disabled: editDisabled,
              onTabChange: (tab) => {
                editor.tab = tab
                render()
              },
              onChange: (stage, rerender) => applyStage(stageIndex, stage, rerender),
              onMove: (dir) => moveStage(stageIndex, dir),
              onDuplicate: () => duplicateStage(stageIndex),
              onDelete: () => deleteStage(stageIndex),
              onClose: () => {
                editor.inspectorOpen = false
                render()
              }
            })
          )
        }
        if (selected.definition) {
          detailChildren.push(
            renderStageHandoffs(
              {
                el,
                t,
                busy: state.busy || readOnly || Boolean(selected.archivedAt),
                onChange: (choice) =>
                  changeDefinition('definition.setHandoff', {
                    id: selected.id,
                    expectedRevision: selected.revision,
                    ...choice
                  }),
                renderCopies: ({ stageId, side, label, saved }) =>
                  stageCopies.render({
                    project: state.projectKey,
                    place: [selected.id, stageId, side],
                    label,
                    saved,
                    busy: state.busy || readOnly || Boolean(selected.archivedAt),
                    onSave: (resources) =>
                      void changeDefinition('definition.setHandoffCopies', {
                        id: selected.id,
                        expectedRevision: selected.revision,
                        stageId,
                        side,
                        resources
                      })
                  })
              },
              selected.definition.stages
            )
          )
        }
      } else {
        detailChildren.push(
          el('div', { className: 'card' }, [
            el('p', {
              text: 'This pipeline cannot be shown as a form yet. Its YAML has errors that prevent rendering the canvas.'
            }),
            el('button', {
              type: 'button',
              text: 'Edit in YAML view',
              onClick: () => {
                state.editorMode = 'yaml'
                render()
              }
            })
          ])
        )
      }
    } else {
      const textarea = el('textarea', {
        className: 'yaml-input',
        'aria-label': 'Pipeline YAML editor'
      })
      textarea.value = state.draft.text
      textarea.readOnly = readOnly
      textarea.addEventListener('input', (e) => {
        state.draft.text = e.target.value
        if (state.yamlImported && state.yamlValidation?.text !== state.draft.text) {
          state.yamlValidation = null
          viewRoot.querySelector('[data-save-yaml]').disabled = true
        }
      })
      const yamlValidation =
        state.yamlValidation && state.yamlValidation.text === state.draft.text
          ? state.yamlValidation
          : null
      const yamlImported =
        state.yamlImported && state.yamlImported.id === selected.id ? state.yamlImported : null
      const importBlocked =
        Boolean(yamlImported) && (!yamlValidation || (yamlValidation.issues || []).length > 0)
      const importInput = el('input', {
        type: 'file',
        accept: '.yaml,.yml,text/yaml,text/plain',
        'aria-label': 'Import a YAML file',
        disabled: state.busy || readOnly || undefined,
        onChange: async () => {
          const file = importInput.files && importInput.files[0]
          if (!file) {
            return
          }
          try {
            state.draft.text = await readUserFile(file)
            state.yamlImported = { name: file.name || '', id: selected.id }
            state.yamlValidation = null
            statusLine.textContent = `Imported ${file.name || 'file'}. Validate it before saving.`
          } catch {
            statusLine.textContent = 'Could not read that file.'
          }
          render()
        }
      })
      detailChildren.push(
        textarea,
        el('label', { className: 'yaml-import' }, [
          el('span', { text: 'Import a YAML file (optional)' }),
          importInput,
          el('span', {
            className: 'pi-field-hint',
            text: yamlImported
              ? `Imported ${yamlImported.name || 'file'}. Validate it before saving.`
              : 'Only a file you choose is read.'
          })
        ]),
        yamlImported && yamlValidation && (yamlValidation.issues || []).length > 0
          ? el(
              'ul',
              { className: 'yaml-import-issues' },
              yamlValidation.issues.map((i) => el('li', { text: i.message, role: 'alert' }))
            )
          : yamlImported && yamlValidation
            ? el('p', {
                className: 'pi-field-hint',
                role: 'status',
                text: 'YAML valid (not auto-executed)'
              })
            : null,
        el('div', { className: 'row-actions' }, [
          el('button', {
            type: 'button',
            text: t.saveYaml,
            'data-save-yaml': '',
            disabled:
              state.busy ||
              readOnly ||
              importBlocked ||
              state.draft.revision !== selected.revision ||
              undefined,
            onClick: async () => {
              const saved = await changeDefinition('definition.saveYaml', {
                id: selected.id,
                rawYaml: state.draft.text,
                expectedRevision: state.draft.revision
              })
              if (saved || !state.libraryError) {
                state.yamlImported = null
                state.yamlValidation = null
                state.pipelineEditor = null
                render()
              }
            }
          }),
          el('button', {
            type: 'button',
            text: t.validateImport,
            disabled: readOnly || undefined,
            onClick: async () => {
              const draft = state.draft
              const text = draft.text
              const res = await invoke('panel.action', {
                projectKey: state.projectKey,
                action: 'definition.validateImport',
                payload: { id: selected.id, rawYaml: text }
              })
              if (draft !== state.draft || text !== draft.text) {
                return
              }
              state.yamlValidation = { text, issues: res.issues || [] }
              statusLine.textContent =
                res.issues.length === 0
                  ? 'YAML valid (not auto-executed)'
                  : `${res.issues.length} validation issue(s)`
              render()
            }
          })
        ])
      )
    }
    detailChildren.push(renderRevisions(changes))
  }
  return el('div', { className: 'split-grid' }, [
    sidebar,
    el('div', { className: 'card' }, detailChildren),
    newDraft.open
      ? renderNewPipelineDialog({
          el,
          draft: newDraft,
          busy: state.busy,
          onStarter: (kind) => {
            newDraft.starter = kind
            newDraft.error = ''
            newDraft.importedText = null
            newDraft.importedName = ''
            newDraft.importIssues = []
            newDraft.importValid = false
            newDraft.validatedKey = ''
            const starter = LV_STARTERS.find((s) => s.kind === kind)
            if (!newDraft.idEdited && starter) {
              newDraft.name = starter.defaultName
              newDraft.id = peSlugifyPipelineId(starter.defaultName)
            }
            render()
          },
          onName: (value) => {
            newDraft.name = value
            if (!newDraft.idEdited) {
              newDraft.id = peSlugifyPipelineId(value)
              viewRoot.querySelector('.new-pipeline-names [aria-label="File ID"]').value =
                newDraft.id
              viewRoot.querySelector('.new-pipeline-names .pipeline-meta-file').textContent =
                `${newDraft.id || 'untitled'}.yaml`
            }
          },
          onId: (value) => {
            newDraft.id = value
            newDraft.idEdited = true
            viewRoot.querySelector('.new-pipeline-names .pipeline-meta-file').textContent =
              `${value.trim() || 'untitled'}.yaml`
          },
          onFile: (file) => void importFileIntoDialog(file),
          onCancel: () => {
            newDraft.open = false
            render()
          },
          onCreate: () => void createFromDialog()
        })
      : null
  ])
}

/** Offers a run or one of its outputs for saving elsewhere, or null when nothing can take it. */
function saveButton(record) {
  const { projectKey, saveTo } = state
  return (
    saveTo &&
    el('button', {
      type: 'button',
      text: saveTo.title,
      onClick: async () => {
        const { type, id, title } = record
        if (!(await offerCapture({ projectKey, title, record: { type, id } }))) {
          state.historyError = t.saveFailed
          render()
        }
      }
    })
  )
}

function renderHistory() {
  const rt = pickRunDetailLocale(navigator.language)
  const pagerKey = runHistoryKey({
    projectKey: state.projectKey,
    workspaceId: state.workspaceId || undefined
  })
  const filtered = runHistoryPager
    .sync(pagerKey, state.runs, state.runsCursor)
    .filter(
      (r) =>
        (!state.statusFilter || r.status === state.statusFilter) && (!state.oneOffOnly || r.oneOff)
    )
  const exportSlot = el('div', { className: 'run-export-slot' })
  const statusSelect = el(
    'select',
    {
      'aria-label': rt.statusAll,
      onChange: (event) => {
        state.statusFilter = event.target.value
        render()
      }
    },
    [
      el('option', { value: '', text: rt.statusAll }),
      el('option', { value: 'running', text: rt.statusRunning }),
      el('option', { value: 'completed', text: rt.statusCompleted }),
      el('option', { value: 'stopped', text: rt.statusStopped })
    ]
  )
  statusSelect.value = state.statusFilter
  const openSession = (sessionId) => openAgentSession({ projectKey: state.projectKey, sessionId })
  async function advanceStage(stageId, handoffNote) {
    const detail = state.selectedRunDetail
    if (!detail?.advance || state.busy) {
      return
    }
    state.busy = true
    state.historyError = ''
    render()
    try {
      const result = await invoke('panel.action', {
        projectKey: state.projectKey,
        action: 'run.advance',
        payload: {
          runId: detail.run.runId,
          stageId,
          expectedRevision: detail.advance.expectedRevision,
          ...(handoffNote ? { handoffNote } : {})
        }
      })
      if (result?.outcome === 'stale-discarded') {
        state.historyError = `${rt.advanceStaleText} ${runRecovery.changedText}`
        await loadRunDetail(detail.run.runId)
        return
      }
      await loadOverview()
      await loadRunDetail(detail.run.runId)
    } catch (error) {
      const isStale = String(error).includes('stale_run_revision')
      state.historyError = isStale ? runRecovery.changedText : actionError(error, rt.advanceFailed)
      if (isStale) {
        await loadRunDetail(detail.run.runId)
      }
    } finally {
      state.busy = false
      render()
      void openPendingSlot()
    }
  }
  async function loadMoreRuns() {
    if (state.busy || !runHistoryPager.hasMore()) {
      return
    }
    const requestKey = pagerKey
    const projectKey = state.projectKey
    const workspaceId = state.workspaceId || undefined
    const cursor = runHistoryPager.nextCursor()
    state.busy = true
    state.historyError = ''
    render()
    try {
      const page = await invoke('panel.read', {
        projectKey,
        view: 'runs',
        limit: 50,
        ...(cursor ? { cursor } : {}),
        ...(workspaceId ? { workspaceId } : {})
      })
      if (projectKey !== state.projectKey || runHistoryPager.current().key !== requestKey) {
        return
      }
      runHistoryPager.append(requestKey, page)
    } catch (error) {
      if (projectKey === state.projectKey) {
        state.historyError = actionError(error, rt.loadMoreFailed)
      }
    } finally {
      state.busy = false
      render()
      void openPendingSlot()
    }
  }
  const list = el('div', { className: 'card' }, [
    el('div', { className: 'run-filters' }, [
      statusSelect,
      el('button', {
        type: 'button',
        text: state.oneOffOnly ? rt.allRuns : rt.oneOffOnly,
        onClick: () => {
          state.oneOffOnly = !state.oneOffOnly
          render()
        }
      }),
      el('button', {
        type: 'button',
        text: t.exportJson,
        disabled: filtered.length === 0 || undefined,
        onClick: () => {
          deliverRunExport({ el }, { runs: filtered, slot: exportSlot })
        }
      })
    ]),
    el('p', {
      className: 'run-list-meta',
      text: rt.runCount.replace('{count}', String(filtered.length))
    }),
    ...(state.workspaceId
      ? [el('p', { className: 'run-workspace-meta', text: workspaceName() })]
      : []),
    exportSlot,
    ...(filtered.length === 0
      ? [el('p', { text: t.noRuns })]
      : filtered.map((run) =>
          el('button', {
            type: 'button',
            className: 'list-item',
            'aria-current': run.runId === state.selectedRunId ? 'true' : 'false',
            onClick: () => {
              state.historyError = ''
              void loadRunDetail(run.runId)
            },
            disabled: state.busy || undefined,
            text: [
              run.pipelineName,
              run.status,
              run.oneOff ? 'one-off' : '',
              run.startedAt ? new Date(run.startedAt).toLocaleString() : '',
              formatCost(t, run.cost)
            ]
              .filter(Boolean)
              .join(' · ')
          })
        )),
    ...(runHistoryPager.hasMore() && !state.busy
      ? [
          el('button', {
            type: 'button',
            className: 'run-load-more',
            text: rt.loadMore,
            onClick: () => void loadMoreRuns()
          })
        ]
      : [])
  ])

  const stopElsewhere = runRecovery.stopElsewhere(state.selectedRunDetail?.run.status)
  const detail = state.selectedRunDetail
    ? el('div', { className: 'card' }, [
        el('strong', {
          text: `${state.selectedRunDetail.run.pipelineName} (${state.selectedRunDetail.run.runId}) · ${formatCost(t, state.selectedRunDetail.run.cost)}`
        }),
        saveButton({
          type: 'run',
          id: state.selectedRunDetail.run.runId,
          title: state.selectedRunDetail.run.pipelineName
        }),
        el('div', { className: 'run-detail-meta' }, [
          el('div', {
            text: [
              state.selectedRunDetail.run.startedAt
                ? rt.startedAt.replace(
                    '{time}',
                    new Date(state.selectedRunDetail.run.startedAt).toLocaleString()
                  )
                : '',
              state.selectedRunDetail.run.finishedAt
                ? new Date(state.selectedRunDetail.run.finishedAt).toLocaleString()
                : ''
            ]
              .filter(Boolean)
              .join(' · ')
          }),
          ...(state.selectedRunDetail.goal
            ? [
                el('div', { className: 'run-section-title', text: rt.goal }),
                el('p', { className: 'run-goal', text: state.selectedRunDetail.goal })
              ]
            : []),
          ...(state.selectedRunDetail.run.oneOff
            ? [
                state.selectedRunDetail.prUrl
                  ? el('a', {
                      href: state.selectedRunDetail.prUrl,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                      text: rt.pullRequest
                    })
                  : el('div', { text: rt.noPullRequest })
              ]
            : [])
        ]),
        state.selectedRunDetail.run.status === 'running' && !stopElsewhere
          ? el('button', {
              type: 'button',
              text: 'Stop pipeline',
              disabled: state.busy || runRecovery.blocksControls() || undefined,
              onClick: async () => {
                if (state.busy) {
                  return
                }
                const run = state.selectedRunDetail.run
                state.busy = true
                state.historyError = ''
                render()
                try {
                  const stopped = await invoke('panel.action', {
                    projectKey: state.projectKey,
                    action: run.oneOff ? 'oneOff.stop' : 'run.stop',
                    payload: { runId: run.runId, ...runRecovery.seenRevision() }
                  })
                  if (!stopped || stopped.status === 'refused') {
                    throw new Error(stopped?.reason || 'Pipeline could not be stopped.')
                  }
                  await loadOverview()
                  await loadRunDetail(run.runId)
                } catch (error) {
                  const isStale = String(error).includes('stale_run_revision')
                  state.historyError = isStale
                    ? runRecovery.changedText
                    : actionError(
                        error,
                        'The pipeline could not be stopped. Refresh and try again.'
                      )
                  if (isStale) {
                    await loadRunDetail(run.runId)
                  }
                } finally {
                  state.busy = false
                  render()
                  void openPendingSlot()
                }
              }
            })
          : null,
        stopElsewhere ? el('p', { text: stopElsewhere }) : null,
        state.historyError ? el('p', { role: 'alert', text: state.historyError }) : null,
        runRecovery.render(state.selectedRunDetail.run.status),
        launchNotice(state.selectedRunDetail.launch),
        renderRequirements({ el, t }, state.selectedRunDetail.requirements ?? []),
        ...state.selectedRunDetail.stages.map((stage) =>
          renderRunStage(
            {
              el,
              t,
              ...state.selectedRunDetail,
              outputs: state.selectedRunDetail.outputs || [],
              saveButton,
              busy: state.busy || runRecovery.blocksControls(),
              advance: state.selectedRunDetail.advance ?? null,
              onAdvance: advanceStage,
              openSession
            },
            stage
          )
        )
      ])
    : el('div', { className: 'card' }, [
        state.historyError ? el('p', { role: 'alert', text: state.historyError }) : null,
        el('p', { text: 'Select a run to inspect stages and costs.' })
      ])

  return el('div', { className: 'split-grid' }, [list, detail])
}

function launchNotice(launch) {
  const text =
    launch?.state === 'unknown'
      ? t.launchUnknown
      : launch?.state === 'pending' && !runRecovery.explainsLaunch()
        ? t.launchPending
        : launch?.state === 'refused'
          ? `${t.launchRefused} ${launch.reason}`
          : launch?.state === 'saved' && launch.reason
            ? t.launchStoppedUnconfirmed
            : null
  return text ? el('p', { role: 'status', text }) : null
}

function renderSettings() {
  const readOnly = Boolean(state.paired)
  const savedTiers = peCleanTierOverrides(state.tierOverrides || {})
  if (!state.tierDraft || state.tierDraftBase === undefined) {
    state.tierDraft = peClone(state.tierOverrides || {})
    state.tierDraftBase = JSON.stringify(savedTiers)
  } else if (
    JSON.stringify(peCleanTierOverrides(state.tierDraft)) === state.tierDraftBase &&
    state.tierDraftBase !== JSON.stringify(savedTiers)
  ) {
    state.tierDraft = peClone(state.tierOverrides || {})
    state.tierDraftBase = JSON.stringify(savedTiers)
  }
  const tierDirty =
    JSON.stringify(peCleanTierOverrides(state.tierDraft || {})) !== state.tierDraftBase
  async function saveTiers() {
    if (state.busy || readOnly) {
      return
    }
    const overrides = peCleanTierOverrides(state.tierDraft || {})
    state.busy = true
    state.tierError = ''
    render()
    try {
      const saved = await invoke('panel.action', {
        projectKey: state.projectKey,
        action: 'settings.saveTiers',
        payload: { overrides }
      })
      state.tierOverrides = saved || overrides
      state.tierDraft = peClone(state.tierOverrides)
      state.tierDraftBase = JSON.stringify(peCleanTierOverrides(state.tierOverrides || {}))
    } catch {
      state.tierError = 'Could not save tier overrides. Press Refresh, then try again.'
    } finally {
      state.busy = false
      render()
      void openPendingSlot()
    }
  }
  return el('div', { className: 'settings-cards' }, [
    renderReplayContent({
      el,
      t,
      settings: state.replayContent,
      draft: state.replayDraft,
      busy: state.busy,
      failed: state.replayFailed,
      confirming: state.replayConfirming,
      onDraft: (draft) => {
        state.replayDraft = draft
      },
      onConfirming: (confirming) => {
        state.replayConfirming = confirming
        render()
      },
      onChange: changeReplayContent
    }),
    el('div', { className: 'card' }, [
      renderTierOverridesEditor({
        el,
        catalog: state.agentCatalog || { agents: [], skills: [] },
        tiers: state.tierDraft || {},
        busy: state.busy,
        disabled: state.busy || readOnly,
        saveDisabled: !tierDirty,
        onChange: (tiers, rerender) => {
          state.tierDraft = tiers
          if (rerender) {
            render()
          } else {
            viewRoot.querySelector('.tier-editor .primary-action').disabled =
              readOnly ||
              state.busy ||
              JSON.stringify(peCleanTierOverrides(tiers)) === state.tierDraftBase
          }
        },
        onSave: () => void saveTiers()
      }),
      state.tierError ? el('p', { role: 'alert', text: state.tierError }) : null,
      readOnly
        ? el('p', {
            role: 'status',
            text: 'Editing is available in Quirky on the computer that hosts this project.'
          })
        : null
    ])
  ])
}

viewRoot.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || state.busy) {
    return
  }
  if (state.newPipeline?.open) {
    state.newPipeline.open = false
  } else if (state.pipelineEditor?.inspectorOpen && state.tab === 'library') {
    state.pipelineEditor.inspectorOpen = false
  } else {
    return
  }
  event.preventDefault()
  render()
})

function render() {
  const scrollLeft = viewRoot.querySelector('.pipeline-flow')?.scrollLeft
  scopeSelect.disabled = state.busy
  refreshBtn.disabled = state.busy
  for (const btn of document.querySelectorAll('[role="tab"]')) {
    btn.disabled = state.busy
    btn.setAttribute('aria-selected', btn.getAttribute('data-tab') === state.tab ? 'true' : 'false')
  }
  viewRoot.replaceChildren()
  if (state.tab === 'library') {
    viewRoot.appendChild(renderLibrary())
    const flow = viewRoot.querySelector('.pipeline-flow')
    if (flow && scrollLeft) {
      flow.scrollLeft = scrollLeft
    }
  } else if (state.tab === 'history') {
    viewRoot.appendChild(renderHistory())
    if (state.projectKey && state.projects.length) {
      viewRoot.appendChild(legacyHistory.render(state.projectKey, state.paired))
    }
  } else {
    viewRoot.appendChild(renderSettings())
  }
}

for (const btn of document.querySelectorAll('[role="tab"]')) {
  btn.addEventListener('click', () => {
    viewTouched = true
    state.tab = btn.getAttribute('data-tab') || 'library'
    for (const other of document.querySelectorAll('[role="tab"]')) {
      other.setAttribute('aria-selected', other === btn ? 'true' : 'false')
    }
    render()
  })
}

scopeSelect.addEventListener('change', () => {
  viewTouched = true
  state.projectKey = scopeSelect.value
  state.goal = ''
  state.agentCatalog = null
  keptPipelineId = state.selectedId
  state.selectedId = null
  clearDefinitionView()
  clearRun()
  state.workspaceId = ''
  state.target = ''
  state.preflight = null
  state.testCommands = null
  state.operationId = null
  state.launchError = ''
  state.replayContent = null
  state.replayDraft = null
  state.replayConfirming = false
  state.replayFailed = false
  state.definitions = []
  state.scopes = []
  state.runs = []
  render()
  void loadOverview()
})
refreshBtn.addEventListener('click', () => {
  void loadOverview()
  void runRecovery.follow()
})
onPanelShown(() => void runRecovery.follow())

registerView(
  1,
  () => ({ projectKey: state.projectKey, tab: state.tab, selectedId: state.selectedId }),
  (saved) => {
    if (saved && typeof saved === 'object' && !viewTouched) {
      const projectKey = saved.projectKey || state.projectKey
      if (state.projects.length && !state.projects.some((p) => p.key === projectKey)) {
        return
      }
      state.projectKey = projectKey
      state.tab = saved.tab || 'library'
      state.selectedId = saved.selectedId || null
      clearDefinitionView()
      if (state.projects.length) {
        scopeSelect.value = projectKey
        void loadOverview()
      }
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
    state.projectKey = state.projects.some((p) => p.key === state.projectKey)
      ? state.projectKey
      : state.projects[0].key
    scopeSelect.value = state.projectKey
    await loadOverview()
  } else {
    statusLine.textContent = 'No approved projects granted to Pipelines.'
  }
}

const ready = init().catch((error) => {
  statusLine.textContent = `Could not load pipelines: ${error instanceof Error ? error.message : String(error)}`
})
let pendingSlot = null

async function openPendingSlot() {
  if (state.busy || !pendingSlot) {
    return
  }
  const { slotId, projectKey, workspaceKey, resourceId } = pendingSlot
  pendingSlot = null
  if (!state.projects.some((p) => p.key === projectKey)) {
    return
  }
  // A saved run or output names its run first.
  const [, runId] = /^(?:run|output):([^/]+)/.exec(resourceId || '') ?? []
  viewTouched = true
  state.projectKey = projectKey
  scopeSelect.value = projectKey
  state.goal = ''
  state.agentCatalog = null
  state.workspaceId = workspaceKey || ''
  state.target = state.workspaceId ? WORKSPACE_TARGET : ''
  keptPipelineId = null
  state.selectedId = slotId === 'record' ? resourceId || null : null
  clearDefinitionView()
  clearRun()
  state.testCommands = null
  state.operationId = null
  state.launchError = ''
  state.tab =
    runId || slotId === 'workspace-pipeline-runs' || slotId === 'workspace-pipeline-badge'
      ? 'history'
      : 'library'
  state.definitions = []
  state.scopes = []
  state.runs = []
  render()
  await loadOverview()
  if (runId) {
    await loadRunDetail(runId)
    return
  }
  viewRoot.querySelector('[aria-label="Run on"]')?.focus()
}

onPanelSlot(async (slot) => {
  await ready
  pendingSlot = slot
  await openPendingSlot()
})
