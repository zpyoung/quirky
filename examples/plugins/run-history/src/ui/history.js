import { invoke, onPanelHidden, onPanelShown } from '@quirky/plugin-sdk/panel'
import { showDelivery } from './delivery-summary.js'
import { liveText, revisionText } from './live-status.js'
import { cost, label, showRunHeader, showStages } from './run-detail.js'
import { ResourceFollower } from './resource-follower.ts'
import { RunFollower } from './run-follower.ts'
import { RunList } from './run-list.ts'

const element = (id) => document.getElementById(id)

let projectKey = ''
let rows = []
let selected
/** Off by default: following a run costs Pipelines more than the reads that a refresh makes. */
let isLive = false
/** Follows the selected run, and only that one. Null while live updates are off. */
let follower = null
/** Follows that run's delivery summary, whose rights can change on their own, or reads it once. */
let deliveryFollower = null
let isHidden = false
let listVersion = 0
let detailVersion = 0
let restoreScroll
let saveTimer

function setText(id, text) {
  const node = element(id)
  if (node.textContent !== text) {
    node.textContent = text
  }
}

function saveView() {
  if (!selected || restoreScroll !== undefined) {
    return
  }
  const scroll = Math.max(0, Math.round(window.scrollY))
  invoke('history.save', { view: { version: 1, selected, scroll, project: projectKey } }).catch(
    () => {}
  )
}

function applySavedScroll() {
  if (restoreScroll !== undefined) {
    window.scrollTo(0, restoreScroll)
    restoreScroll = undefined
  }
}

function clearDetail() {
  element('run').replaceChildren()
  element('stage-list').replaceChildren()
  element('stages').hidden = true
  setText('revision', '')
}

function closeRun() {
  ++detailVersion
  follower?.close()
  follower = null
  deliveryFollower?.close()
  deliveryFollower = null
  showDelivery(element('delivery'), { view: null })
  setText('live', '')
  clearDetail()
}

/** What the panel read before live runs existed, for a provider that has none. */
async function readRun(runId, cursor) {
  const version = ++detailVersion
  const more = element('stages')
  more.hidden = true
  try {
    const result = await invoke('panel.get', { projectKey, runId, cursor })
    if (version !== detailVersion) {
      return
    }
    const list = element('stage-list')
    const page = result.stages.map((stage) => ({ summary: stage, detail: stage }))
    if (cursor) {
      const added = document.createElement('div')
      showStages(added, page)
      list.append(...added.childNodes)
    } else {
      showRunHeader(element('run'), result.run)
      showStages(list, page)
    }
    if (!list.children.length) {
      element('run').append(label('p', 'No stages recorded.'))
    }
    applySavedScroll()
    more.hidden = !result.cursor
    more.onclick = () => readRun(runId, result.cursor)
  } catch {
    if (version !== detailVersion) {
      return
    }
    if (cursor) {
      return readRun(runId)
    }
    clearDetail()
    element('run').append(label('p', 'Stage details unavailable. Refresh the list to retry.'))
  }
}

function fillRow(button, row) {
  button.replaceChildren(
    row.pipelineName || row.scopeId || row.runId,
    label('small', `${row.status} · ${new Date(row.startedAt).toLocaleString()}`),
    label('small', cost(row.cost) + (row.archivedAt ? ' · Archived' : ''))
  )
}

function updateRow(run) {
  const row = rows.find(({ runId }) => runId === run.runId)
  const button = [...element('runs').children].find(({ dataset }) => dataset.run === run.runId)
  if (row && button) {
    Object.assign(row, run)
    fillRow(button, row)
  }
}

function showRun(runId, state) {
  const { phase, reason, run, stages } = state
  if (phase === 'unavailable' && reason === 'revoked') {
    leaveProject()
    return
  }
  setText('live', liveText(state))
  if (phase === 'fallback') {
    setText('revision', '')
    void readRun(runId)
    return
  }
  if (phase === 'unavailable') {
    ++detailVersion
    clearDetail()
    return
  }
  if (!run) {
    if (element('revision').textContent) {
      clearDetail()
    }
    return
  }
  // A read through `panel.get` that is still running would bring back something older.
  ++detailVersion
  element('stages').hidden = true
  setText('revision', revisionText(state))
  showRunHeader(element('run'), run)
  showStages(element('stage-list'), stages)
  if (!stages.length) {
    element('run').append(label('p', 'No stages recorded.'))
  }
  updateRow(run)
  if (stages.every(({ detail }) => detail)) {
    applySavedScroll()
  }
}

function acceptDelivery(state) {
  showDelivery(element('delivery'), state)
  if (!isLive && state.view && state.phase !== 'reconnecting') {
    // The answer stays on screen until its own expiry.
    deliveryFollower?.pause()
  }
}

/** A refresh also asks again for a run that is already open. Another page of the list doesn't. */
function inspect(runId, isRefresh = true) {
  for (const button of element('runs').children) {
    button.setAttribute('aria-pressed', String(button.dataset.run === runId))
  }
  const isNew = !deliveryFollower || selected !== runId || (follower !== null) !== isLive
  if (isNew) {
    closeRun()
    selected = runId
    showRunHeader(element('run'), { runId })
    follower = isLive
      ? new RunFollower({ projectKey, runId }, invoke, (state) => showRun(runId, state))
      : null
    deliveryFollower = new ResourceFollower(
      { projectKey, type: 'run-delivery', key: runId },
      invoke,
      acceptDelivery
    )
  }
  if ((isNew || isRefresh) && !(isLive && isHidden)) {
    if (follower) {
      follower.start()
    } else {
      setText('live', liveText({ phase: 'off' }))
      void readRun(runId)
    }
    deliveryFollower.start()
  }
}

function render(isRefresh = true) {
  const status = element('filter').value
  const visible = rows.filter((row) => !status || status === row.status)
  element('runs').replaceChildren(
    ...visible.map((row) => {
      const button = document.createElement('button')
      button.dataset.run = row.runId
      fillRow(button, row)
      button.onclick = () => {
        restoreScroll = undefined
        inspect(row.runId)
        saveView()
      }
      return button
    })
  )
  setText('notice', visible.length ? '' : 'No matching runs in the loaded results.')
  if (visible.length) {
    inspect((visible.find((row) => row.runId === selected) ?? visible[0]).runId, isRefresh)
  } else {
    closeRun()
  }
}

/** Nothing of a project stays on screen once another one is chosen or its grant is gone. */
function clearProject() {
  ++listVersion
  rows = []
  closeRun()
  element('runs').replaceChildren()
  element('more').hidden = true
}

/** The host ends a view the same way for a lost grant and for Pipelines being turned off. */
function leaveProject() {
  clearProject()
  setText('coverage', '')
  setText('notice', 'Runs in this project are no longer available here. Refresh to look again.')
}

async function openProjects(wanted) {
  const catalog = await invoke('history.projects', {}).catch((error) => {
    // The host refuses the list itself once no project is left.
    if (String(error).includes('scope_denied')) {
      return { approved: [] }
    }
    throw error
  })
  const labels = new Map([
    ...(catalog.projects ?? []).map(({ id, displayName }) => [`project:${id}`, displayName]),
    ...(catalog.folders ?? []).map(({ id, name }) => [`folder:${id}`, name])
  ])
  const approved = catalog.approved ?? []
  const next = [projectKey, wanted].find((key) => approved.includes(key)) ?? approved[0] ?? ''
  if (next !== projectKey) {
    clearProject()
    projectKey = next
  }
  const chooser = element('project')
  chooser.replaceChildren(
    ...approved.map((key) => {
      const option = label('option', labels.get(key) ?? key)
      option.value = key
      return option
    })
  )
  chooser.value = projectKey
  chooser.hidden = approved.length < 2
}

/** Reads the list again, or continues the one that is shown. */
async function load(shown) {
  const version = ++listVersion
  const more = element('more')
  more.hidden = true
  try {
    if (!projectKey) {
      setText('coverage', 'No approved projects')
      rows = []
      render()
      return
    }
    const status = element('filter').value
    const project = projectKey
    const list =
      shown ??
      new RunList((cursor) => invoke('panel.list', { projectKey: project, cursor, status }))
    const page = await (shown ? list.readOlder() : list.readFirst())
    if (shown) {
      await list.catchUp()
    }
    if (version !== listVersion) {
      return
    }
    setText(
      'coverage',
      page.coverage === 'history'
        ? 'Saved runs · including archived workstreams'
        : page.coverage === 'degraded'
          ? 'Storage unavailable · results may be incomplete'
          : 'Current runs only'
    )
    rows = list.runs()
    more.hidden = !list.hasOlder
    more.onclick = () => load(list)
    render(!shown)
  } catch (error) {
    if (version !== listVersion) {
      return
    }
    console.warn('Run History list failed', error.code, error.message)
    if (shown) {
      rows = []
      return load()
    }
    if (String(error).includes('scope_denied')) {
      leaveProject()
    } else {
      setText('notice', 'Could not load runs. Refresh to request the latest results.')
    }
  }
}

async function refresh(wanted) {
  try {
    await openProjects(wanted)
  } catch {
    setText('notice', 'Could not load runs. Refresh to request the latest results.')
    return
  }
  await load()
}

window.addEventListener(
  'scroll',
  () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(saveView, 400)
  },
  { passive: true }
)
element('refresh').onclick = () => refresh()
element('project').onchange = ({ target }) => {
  clearProject()
  projectKey = target.value
  selected = undefined
  restoreScroll = undefined
  setText('coverage', 'Loading coverage…')
  setText('notice', 'Loading runs…')
  void load()
}
element('filter').onchange = () => {
  invoke('history.save', { status: element('filter').value }).catch(() => {
    setText('notice', 'Filter could not be saved.')
  })
  void load()
}
element('follow').onchange = ({ target }) => {
  isLive = target.checked
  render()
  invoke('history.save', { live: isLive }).catch(() => {
    setText('notice', 'Live updates could not be saved.')
  })
}
onPanelHidden(() => {
  isHidden = true
  follower?.pause()
  deliveryFollower?.pause()
})
onPanelShown(() => {
  isHidden = false
  if (follower) {
    follower.start()
    deliveryFollower.start()
  }
})
let resyncTimer
window.quirky.on('publish', ({ topic }) => {
  if (topic !== 'history.invalidated' && topic !== 'quirky.resync') {
    return
  }
  clearTimeout(resyncTimer)
  resyncTimer = setTimeout(() => refresh(), 200)
})

invoke('history.filter')
  .catch(() => ({}))
  .then((saved) => {
    isLive = saved.live === true
    element('follow').checked = isLive
    element('follow').disabled = false
    if (listVersion) {
      return
    }
    if (typeof saved.value === 'string') {
      element('filter').value = saved.value
    }
    const { view } = saved
    if (
      view?.version === 1 &&
      typeof view.selected === 'string' &&
      Number.isSafeInteger(view.scroll)
    ) {
      selected = view.selected
      restoreScroll = view.scroll
    }
    return refresh(view?.project)
  })
