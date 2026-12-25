import {
  invoke,
  onPanelShown,
  onPanelSlot,
  panelMessages,
  registerView
} from '@quirky/plugin-sdk/panel'
import { changeResults, changeSection } from './change-view.js'
import { consultationSection, domainSection, proposalSections, ruleSection } from './domain-view.js'
import { el } from './element.js'
import { pilotSection } from './pilot-view.js'
import catalogs from './translations.json'

const FOLLOW_MS = 30_000

const { t, language } = panelMessages(catalogs, document.documentElement.lang || navigator.language)
/** The words for a code, or the code itself when a newer worker sends one this panel lacks. */
const label = (group, name) => {
  const key = `${group}.${name}`
  const text = t(key)
  return text === key ? name : text
}
const main = document.querySelector('main')
const scope = document.getElementById('project-scope')
const refresh = document.getElementById('refresh-btn')
const status = document.getElementById('status-line')
const view = document.getElementById('view-root')

const state = {
  projects: [],
  canManage: false,
  projectKey: '',
  /** @type {string | null} */
  changeId: null,
  confirmingDelete: false
}
/** What a person has typed, so a refresh doesn't lose it. */
const drafts = new Map()
let shown = ''
let version = 0
let timer

document.documentElement.lang = language
document.getElementById('app-title').textContent = t('title')
main.setAttribute('aria-label', t('title'))
view.setAttribute('aria-label', t('title'))
scope.setAttribute('aria-label', t('projectOrFolder'))
refresh.textContent = t('refresh')

const dates = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
const time = (value) => dates.format(new Date(value))

function duration(milliseconds) {
  const [unit, size] =
    milliseconds >= 3_600_000
      ? ['hour', 3_600_000]
      : milliseconds >= 60_000
        ? ['minute', 60_000]
        : ['second', 1000]
  return new Intl.NumberFormat(language, {
    style: 'unit',
    unit,
    unitDisplay: 'narrow',
    maximumFractionDigits: 1
  }).format(milliseconds / size)
}
function amount({ currency, micros }) {
  const value = Number(micros) / 1_000_000
  const digits = { minimumFractionDigits: 2, maximumFractionDigits: 4 }
  return /^[A-Z]{3}$/.test(currency)
    ? new Intl.NumberFormat(language, { style: 'currency', currency, ...digits }).format(value)
    : `${new Intl.NumberFormat(language, digits).format(value)} ${currency}`
}

function say(text, alert = false) {
  status.setAttribute('role', alert ? 'alert' : 'status')
  if (status.textContent !== text) {
    status.textContent = text
  }
}

function explain(error) {
  const message = error instanceof Error ? error.message : String(error)
  main.removeAttribute('aria-busy')
  say(t(message.includes('scope_denied') ? 'projectDenied' : 'readFailed'), true)
}

const button = (name, text, onclick, attributes = {}) =>
  el('button', { type: 'button', 'data-focus': name, onclick, ...attributes }, text)

function field(name, text, tag, attributes = {}, children = []) {
  const id = `field-${name}`
  const control = el(
    tag,
    {
      id,
      'data-focus': name,
      oninput: () => drafts.set(name, control.value),
      ...attributes
    },
    children
  )
  if (drafts.has(name)) {
    control.value = drafts.get(name)
  }
  return el(
    'div',
    { class: tag === 'textarea' ? 'wide' : null },
    el('label', { for: id }, text),
    control
  )
}

async function act(change) {
  const { projectKey } = state
  try {
    const outcome = await invoke('panel.action', { projectKey, change })
    if (outcome.ok) {
      for (const name of drafts.keys()) {
        if (change.changeId && name.includes(change.changeId)) {
          drafts.delete(name)
        }
      }
    }
    await show()
    if (!outcome.ok) {
      say(label('refused', outcome.code), true)
    }
  } catch (error) {
    explain(error)
  }
}

function storedDataSection() {
  const ask = (confirming) => () => {
    state.confirmingDelete = confirming
    show(confirming ? 'cancel' : 'delete').catch(explain)
  }
  const remove = () => {
    state.confirmingDelete = false
    return act({ action: 'project.delete' })
  }
  const controls = state.confirmingDelete
    ? [
        el('span', {}, t('deleteQuestion')),
        button('confirm', t('deleteConfirm'), remove, { class: 'destructive' }),
        button('cancel', t('cancel'), ask(false))
      ]
    : [button('delete', t('delete'), ask(true), { class: 'destructive' })]
  return el(
    'section',
    { 'aria-label': t('storedData') },
    el('h2', {}, t('storedData')),
    el('p', { class: 'muted' }, t('storedDataNote')),
    state.canManage
      ? el('div', { class: 'actions' }, controls)
      : el('p', { class: 'muted' }, t('manageOnDesktop'))
  )
}

function draw(nodes, focus) {
  const { activeElement } = document
  const key = focus ?? (view.contains(activeElement) ? activeElement.dataset.focus : undefined)
  const find = (name) => view.querySelector(`[data-focus="${CSS.escape(name)}"]`)
  const scrolled = [...view.querySelectorAll('.table-scroll')].map((table) => [
    table.dataset.focus,
    table.scrollLeft
  ])
  view.replaceChildren(...nodes)
  for (const [name, left] of scrolled) {
    const table = find(name)
    if (table) {
      table.scrollLeft = left
    }
  }
  if (key) {
    // The control may be gone, such as Accept once a map is accepted.
    const target = find(key) ?? view
    target.focus({ preventScroll: !focus })
  }
}

async function show(focus) {
  const { projectKey, changeId, confirmingDelete, canManage } = state
  if (!projectKey) {
    return
  }
  const current = (version += 1)
  let data
  try {
    data = await invoke('panel.read', { projectKey })
  } catch (error) {
    if (current === version) {
      throw error
    }
  }
  if (current !== version) {
    return
  }
  main.removeAttribute('aria-busy')
  say(t(canManage ? 'ready' : 'readOnly'))
  const next = JSON.stringify([projectKey, changeId, confirmingDelete, data])
  if (next === shown && !focus) {
    return
  }
  shown = next
  const context = {
    t,
    label,
    time,
    duration,
    amount,
    canManage,
    button,
    act,
    field,
    draft: (name) => drafts.get(name) ?? '',
    openChange: (id) => navigate(id, 'heading'),
    back: () => navigate(null, `change:${changeId}`)
  }
  draw(
    changeId
      ? changeResults(
          data.changes.find(({ id }) => id === changeId),
          context
        )
      : [
          ...proposalSections(data, context),
          changeSection(data, context),
          domainSection(data, context),
          ruleSection(data, context),
          consultationSection(data, context),
          pilotSection(data, context),
          storedDataSection()
        ],
    focus
  )
}

function navigate(changeId, focus) {
  state.changeId = changeId
  show(focus).catch(explain)
}

function follow() {
  clearTimeout(timer)
  if (document.hidden) {
    return
  }
  show().catch(explain)
  timer = setTimeout(follow, FOLLOW_MS)
}

function select(projectKey, changeId = null) {
  if (!state.projects.some(({ key }) => key === projectKey)) {
    return
  }
  Object.assign(state, { projectKey, changeId, confirmingDelete: false })
  scope.value = projectKey
  shown = ''
  drafts.clear()
  view.replaceChildren()
  main.setAttribute('aria-busy', 'true')
  follow()
}

const ready = invoke('panel.projects', {}).then(({ projects, canManage }) => {
  Object.assign(state, { projects, canManage })
  scope.replaceChildren(
    ...projects.map(({ key, label: name }) => el('option', { value: key }, name))
  )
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
refresh.addEventListener('click', follow)
document.addEventListener('visibilitychange', follow)
onPanelShown(follow)
onPanelSlot(({ projectKey }) => ready.then(() => projectKey && select(projectKey)))
registerView(
  1,
  () => ({ projectKey: state.projectKey, changeId: state.changeId }),
  (saved) =>
    ready.then(() => {
      if (saved && typeof saved === 'object' && saved.projectKey) {
        select(saved.projectKey, typeof saved.changeId === 'string' ? saved.changeId : null)
      }
    })
)
