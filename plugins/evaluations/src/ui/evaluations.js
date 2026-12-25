import {
  invoke,
  onPanelShown,
  onPanelSlot,
  panelMessages,
  registerView
} from '@quirky/plugin-sdk/panel'
import { decisionReasons } from './decision-reasons.js'
import { driftCountsView } from './drift-counts-view.js'
import { el } from './element.js'
import { filterFields, overviewResults } from './overview-view.js'
import { runResults } from './run-view.js'
import { runValues } from './run-values.js'
import { SECTIONS, SHARED_TEXTS } from './section-registry.js'
import runTexts from './translations.json'

const FOLLOW_MS = 30_000
const CONTINUE_MS = 1000
const PAGE = 25

const allTexts = [runTexts, ...SHARED_TEXTS, ...SECTIONS.flatMap(({ texts }) => texts)]
const catalogs = Object.fromEntries(
  Object.keys(runTexts).map((name) => [
    name,
    Object.assign({}, ...allTexts.map((texts) => texts[name]))
  ])
)
const { t, language } = panelMessages(catalogs, document.documentElement.lang || navigator.language)
const has = (key) => t(key) !== key
const values = runValues({ t, language })
const main = document.querySelector('main')
const scope = document.getElementById('project-scope')
const refresh = document.getElementById('refresh-btn')
const status = document.getElementById('status-line')
const view = document.getElementById('view-root')
const sections = document.getElementById('sections')

const state = {
  projects: [],
  canManage: false,
  projectKey: '',
  /** `runs` or the ID of a registered section. */
  section: 'runs',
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
sections.setAttribute('aria-label', t('sections'))
const names = {
  runs: t('overview'),
  ...Object.fromEntries(SECTIONS.map(({ id, nameKey }) => [id, t(nameKey)]))
}
const tabs = Object.entries(names).map(([section, name]) => {
  const tab = el('button', { type: 'button', onclick: () => openSection(section) }, name)
  sections.append(tab)
  return { section, tab }
})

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

const parts = {
  t,
  has,
  ...decisionReasons({ t, has }),
  language,
  values,
  state,
  say,
  draw,
  explain,
  openRun: (runId) => {
    state.section = 'runs'
    navigate({ runId }, 'heading')
  },
  openCase: (caseKey) => openSection('datasets', { caseKey }),
  openExperiment: (experimentId) => openSection('experiments', { experimentId }),
  openSearch: (searchId) => openSection('experiments', { searchId }),
  openChange: (proposalId) => openSection('improvements', { proposalId })
}
const drift = driftCountsView(parts)
/** These redraw only after their own work. Nothing else changes them while they are open. */
const editors = Object.fromEntries(SECTIONS.map(({ id, panel }) => [id, panel(parts)]))

function resetEditors(section, opened) {
  for (const [id, editor] of Object.entries(editors)) {
    editor.reset(id === section ? opened : undefined)
  }
}

function openSection(section, opened) {
  resetEditors(section, opened)
  shown = ''
  navigate({ section, runId: null }, opened ? 'heading' : undefined)
}

function markSection() {
  for (const { section, tab } of tabs) {
    if (section === state.section) {
      tab.setAttribute('aria-current', 'page')
    } else {
      tab.removeAttribute('aria-current')
    }
  }
}

async function show(focus) {
  const { projectKey, runId, filter, limit } = state
  if (!projectKey) {
    return
  }
  markSection()
  const editor = editors[state.section]
  if (editor) {
    version += 1
    filters.root.hidden = true
    view.setAttribute('aria-label', names[state.section])
    try {
      await editor.show(focus)
    } finally {
      main.removeAttribute('aria-busy')
    }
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
          makeCase: state.canManage ? () => openSection('datasets', { runId }) : null,
          projectLabel: state.projects.find(({ key }) => key === projectKey)?.label ?? projectKey,
          back: () => navigate({ runId: null }, `run:${runId}`)
        })
      : [
          ...overviewResults(data, {
            ...context,
            openOutcomes: () => openSection('outcomes'),
            showMore: () => navigate({ limit: limit + PAGE })
          }),
          drift.root,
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
  if (editors[state.section]) {
    // Drawing these again would lose what is being typed.
    timer = setTimeout(follow, FOLLOW_MS)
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
    if (state.section === 'runs') {
      await show()
    }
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
    section: Object.hasOwn(names, saved.section ?? '') ? saved.section : 'runs',
    filter: saved.filter ?? {},
    runId: saved.runId ?? null,
    limit: PAGE,
    confirmingDelete: false
  })
  resetEditors()
  drift.reset()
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
    // Someone may have opened a section while the projects were loading.
    select(projects[0].key, { section: state.section })
  }
}, explain)

scope.addEventListener('change', () => select(scope.value))
refresh.addEventListener('click', () => {
  const editor = editors[state.section]
  if (editor && !editor.refresh) {
    show().catch(explain)
    return
  }
  say(t('reading'))
  if (editor) {
    editor.refresh().catch(explain)
    return
  }
  void follow(true)
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    void follow()
  }
})
onPanelShown(() => follow())
onPanelSlot(({ projectKey }) =>
  ready.then(() => projectKey && select(projectKey, { section: state.section }))
)
registerView(
  1,
  () => ({
    projectKey: state.projectKey,
    section: state.section,
    filter: state.filter,
    runId: state.runId
  }),
  (saved) =>
    ready.then(() => {
      if (saved && typeof saved === 'object' && saved.projectKey) {
        select(saved.projectKey, saved)
      }
    })
)
