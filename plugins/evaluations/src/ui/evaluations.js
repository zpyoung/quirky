import {
  invoke,
  onPanelShown,
  onPanelSlot,
  panelMessages,
  registerView
} from '@quirky/plugin-sdk/panel'
import { el } from './element.js'
import { filterFields, overviewResults } from './overview-view.js'
import { runResults } from './run-view.js'
import { runValues } from './run-values.js'
import catalogs from './translations.json'

const FOLLOW_MS = 30_000
const CONTINUE_MS = 1000
const PAGE = 25

const { t, language } = panelMessages(catalogs, document.documentElement.lang || navigator.language)
const values = runValues({ t, language })
const main = document.querySelector('main')
const scope = document.getElementById('project-scope')
const refresh = document.getElementById('refresh-btn')
const status = document.getElementById('status-line')
const view = document.getElementById('view-root')

const state = {
  projects: [],
  canManage: false,
  projectKey: '',
  filter: {},
  limit: PAGE,
  /** @type {string | null} */
  runId: null,
  confirmingDelete: false
}
let filters
let results
let shown = ''
let version = 0
let timer
let pass

document.documentElement.lang = language
document.getElementById('app-title').textContent = t('title')
main.setAttribute('aria-label', t('title'))
view.setAttribute('aria-label', t('overview'))
scope.setAttribute('aria-label', t('projectOrFolder'))
refresh.textContent = t('refresh')

function say(text, alert = false) {
  status.setAttribute('role', alert ? 'alert' : 'status')
  if (status.textContent !== text) {
    status.textContent = text
  }
}

function explain(error) {
  const message = error instanceof Error ? error.message : String(error)
  main.removeAttribute('aria-busy')
  say(message.includes('scope_denied') ? t('projectDenied') : t('readFailed'), true)
}

function describe({ observing, provider, listing }) {
  if (!observing) {
    return t('paused')
  }
  if (provider === 'ok') {
    return listing ? t('reading') : t('observing')
  }
  return provider === 'unchecked' ? t('reading') : t(`provider.${provider}`)
}

function storedDataSection(observation) {
  const act = (action) => async () => {
    state.confirmingDelete = false
    try {
      await invoke('panel.action', { projectKey: state.projectKey, action })
      await show()
      follow()
    } catch (error) {
      explain(error)
    }
  }
  const button = (name, text, onclick, className) =>
    el('button', { type: 'button', 'data-focus': name, class: className, onclick }, text)
  const ask = (confirming) => () => {
    state.confirmingDelete = confirming
    void show(confirming ? 'cancel' : 'delete')
  }
  const controls = state.confirmingDelete
    ? [
        el('span', {}, t('deleteQuestion')),
        button('confirm', t('deleteConfirm'), act('delete'), 'destructive'),
        button('cancel', t('cancel'), ask(false))
      ]
    : [
        observation.observing
          ? button('observing', t('pause'), act('pause'))
          : button('observing', t('resume'), act('resume')),
        button('delete', t('delete'), ask(true), 'destructive')
      ]
  return el(
    'section',
    { 'aria-label': t('storedData') },
    el('h2', {}, t('storedData')),
    el(
      'p',
      { class: 'muted' },
      observation.syncedAt === null
        ? t('neverRead')
        : t('lastRead', { time: values.time(observation.syncedAt) })
    ),
    el('p', { class: 'muted' }, t('storedDataNote')),
    state.canManage
      ? el('div', { class: 'actions' }, controls)
      : el('p', { class: 'muted' }, t('manageOnDesktop'))
  )
}

function draw(nodes, focus) {
  const { activeElement } = document
  const key = focus ?? (results.contains(activeElement) ? activeElement.dataset.focus : undefined)
  const find = (name) => results.querySelector(`[data-focus="${CSS.escape(name)}"]`)
  const scrolled = [...results.querySelectorAll('.table-scroll')].map((table) => [
    table.dataset.focus,
    table.scrollLeft
  ])
  results.replaceChildren(...nodes)
  for (const [name, left] of scrolled) {
    const table = find(name)
    if (table) {
      table.scrollLeft = left
    }
  }
  if (key) {
    // The control may be gone, such as Show more after the last page.
    const target = find(key) ?? view
    target.focus({ preventScroll: !focus })
  }
}

async function show(focus) {
  const { projectKey, runId, filter, limit } = state
  if (!projectKey) {
    return
  }
  const current = (version += 1)
  let data
  try {
    data = await invoke(
      'panel.read',
      runId ? { projectKey, view: 'run', runId } : { projectKey, view: 'overview', filter, limit }
    )
  } catch (error) {
    if (current === version) {
      throw error
    }
  }
  if (current !== version) {
    return
  }
  filters.root.hidden = runId !== null
  const { observation, ...content } = data
  view.setAttribute('aria-label', content.run?.pipelineName ?? t('overview'))
  say(describe(observation))
  if (!runId) {
    filters.update(data.choices, filter)
  }
  main.removeAttribute('aria-busy')
  const next = JSON.stringify([projectKey, runId, state.confirmingDelete, runId ? content : data])
  if (next === shown && !focus) {
    return
  }
  shown = next
  const context = { t, values, language, openRun }
  draw(
    runId
      ? runResults(data, {
          ...context,
          projectLabel: state.projects.find(({ key }) => key === projectKey)?.label ?? projectKey,
          back: () => navigate({ runId: null }, `run:${runId}`)
        })
      : [
          ...overviewResults(data, {
            ...context,
            showMore: () => navigate({ limit: limit + PAGE })
          }),
          storedDataSection(observation)
        ],
    focus
  )
}

function navigate(changes, focus) {
  Object.assign(state, changes)
  show(focus).catch(explain)
}
function openRun(runId) {
  navigate({ runId }, 'heading')
}

async function follow(full = false) {
  clearTimeout(timer)
  const { projectKey } = state
  if (!projectKey || document.hidden) {
    return
  }
  const current = (pass = Symbol('pass'))
  let wait = FOLLOW_MS
  try {
    const outcome = await invoke('panel.sync', { projectKey, full })
    if (current !== pass) {
      return
    }
    if (outcome.state === 'ok' && !outcome.complete) {
      wait = CONTINUE_MS
    }
    await show()
  } catch (error) {
    if (current === pass) {
      explain(error)
    }
  } finally {
    if (current === pass) {
      timer = setTimeout(follow, wait)
    }
  }
}

function select(projectKey, saved = {}) {
  if (!state.projects.some(({ key }) => key === projectKey)) {
    return
  }
  Object.assign(state, {
    projectKey,
    filter: saved.filter ?? {},
    runId: saved.runId ?? null,
    limit: PAGE,
    confirmingDelete: false
  })
  scope.value = projectKey
  shown = ''
  filters = filterFields({
    t,
    values,
    filter: state.filter,
    onChange: (filter) => {
      const revisions = filter.pipelineId === state.filter.pipelineId
      navigate({
        filter: { ...filter, definitionKey: revisions ? filter.definitionKey : undefined },
        limit: PAGE
      })
    }
  })
  results = el('div', { id: 'results' })
  view.replaceChildren(filters.root, results)
  main.setAttribute('aria-busy', 'true')
  show().then(() => follow(), explain)
}

const ready = invoke('panel.projects', {}).then(({ projects, canManage }) => {
  Object.assign(state, { projects, canManage })
  scope.replaceChildren(...projects.map(({ key, label }) => el('option', { value: key }, label)))
  if (projects.length === 0) {
    scope.disabled = true
    refresh.disabled = true
    main.removeAttribute('aria-busy')
    say(t('noProjects'))
    return
  }
  if (!state.projectKey) {
    select(projects[0].key)
  }
}, explain)

scope.addEventListener('change', () => select(scope.value))
refresh.addEventListener('click', () => {
  say(t('reading'))
  void follow(true)
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    void follow()
  }
})
onPanelShown(() => follow())
onPanelSlot(({ projectKey }) => ready.then(() => projectKey && select(projectKey)))
registerView(
  1,
  () => ({ projectKey: state.projectKey, filter: state.filter, runId: state.runId }),
  (saved) =>
    ready.then(() => {
      if (saved && typeof saved === 'object' && saved.projectKey) {
        select(saved.projectKey, saved)
      }
    })
)
