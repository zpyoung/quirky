import {
  captureDestination,
  invoke,
  offerCapture,
  onPanelShown,
  onPanelSlot,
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
import { renderReplayContent } from './replay-content-view.js'
import { formatCost, renderRequirements, renderRunStage } from './run-detail-view.js'
import { followRunRecovery, isAccessLost } from './run-recovery-follow.js'
import { createStageCopies } from './stage-exact-copies.js'
import { renderStageHandoffs, usesHandoffs } from './stage-handoff-view.js'
import { renderTestCommands } from './test-commands-view.js'

const t = pickLocale(navigator.language)
const state = {
  projectKey: '',
  projects: [],
  tab: 'library',
  definitions: [],
  selectedId: null,
  editorMode: 'visual',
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
  state.draft = null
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
    invoke('panel.read', { projectKey, view: 'overview' }),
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
  state.preflight = preflight
  state.scopes = data.scopes || []
  state.definitions = data.definitions || []
  state.runs = data.runs?.runs || []
  state.workstreams = data.workstreams || { available: false }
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
    return
  }
  const { projectKey } = state
  const showRevisions = state.revisions.length > 0
  state.busy = true
  state.libraryError = ''
  render()
  try {
    const saved = await invoke('panel.action', { projectKey, action, payload })
    state.selectedId = saved.id
    if (state.draft?.text === saved.rawYaml) {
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
    state.operationId = null
    state.launchError = ''
    render()
    void loadTestCommands()
  })
  const activeRun = state.runs.find(
    (r) => r.scopeId === state.target && r.status === 'running'
  )?.runId
  const blocked = onWorkspace ? workspaceBlock(selected) : ''
  const canStart = () =>
    !state.busy &&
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

function renderLibrary() {
  const selected = selectedDefinition()
  const sidebar = el('div', { className: 'card' }, [
    el('div', { className: 'row-actions' }, [
      el('button', {
        type: 'button',
        text: t.newPipeline,
        disabled: state.busy || undefined,
        onClick: () => {
          const id = window.prompt('Pipeline id (kebab-case)', 'custom-flow')
          if (id) {
            void changeDefinition('definition.create', { id, starter: 'blank' })
          }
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
          onClick: () => {
            state.editorMode = state.editorMode === 'visual' ? 'yaml' : 'visual'
            render()
          }
        }),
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
              disabled: state.busy || undefined,
              onClick: () =>
                void changeDefinition('definition.archive', {
                  id: selected.id,
                  expectedRevision: selected.revision
                })
            })
      ]),
      state.libraryError ? el('p', { role: 'alert', text: state.libraryError }) : null,
      renderFileEdit(changes),
      renderStaleDraft(changes)
    )
    detailChildren.push(renderLaunch(selected))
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
        ),
        renderStageHandoffs(
          {
            el,
            t,
            busy: state.busy || Boolean(selected.archivedAt),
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
                busy: state.busy || Boolean(selected.archivedAt),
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
    } else {
      const textarea = el('textarea', {
        className: 'yaml-input',
        'aria-label': 'Pipeline YAML editor'
      })
      textarea.value = state.draft.text
      textarea.addEventListener('input', (e) => {
        state.draft.text = e.target.value
      })
      detailChildren.push(
        textarea,
        el('div', { className: 'row-actions' }, [
          el('button', {
            type: 'button',
            text: t.saveYaml,
            disabled: state.busy || state.draft.revision !== selected.revision || undefined,
            onClick: () =>
              void changeDefinition('definition.saveYaml', {
                id: selected.id,
                rawYaml: state.draft.text,
                expectedRevision: state.draft.revision
              })
          }),
          el('button', {
            type: 'button',
            text: t.validateImport,
            onClick: async () => {
              const res = await invoke('panel.action', {
                projectKey: state.projectKey,
                action: 'definition.validateImport',
                payload: { id: selected.id, rawYaml: state.draft.text }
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
    detailChildren.push(renderRevisions(changes))
  }
  return el('div', { className: 'split-grid' }, [
    sidebar,
    el('div', { className: 'card' }, detailChildren)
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
            onClick: () => {
              state.historyError = ''
              void loadRunDetail(run.runId)
            },
            disabled: state.busy || undefined,
            text: `${run.pipelineName} · ${run.status} · ${formatCost(t, run.cost)}`
          })
        ))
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
              saveButton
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
  const pre = el('pre', {
    className: 'diff-view',
    text: JSON.stringify(state.tierOverrides, null, 2)
  })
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
      el('strong', { text: 'Model Tier Overrides (plugin-owned)' }),
      pre
    ])
  ])
}

function render() {
  scopeSelect.disabled = state.busy
  refreshBtn.disabled = state.busy
  for (const btn of document.querySelectorAll('[role="tab"]')) {
    btn.disabled = state.busy
    btn.setAttribute('aria-selected', btn.getAttribute('data-tab') === state.tab ? 'true' : 'false')
  }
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
