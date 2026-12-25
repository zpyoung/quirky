import { invoke, onPanelSlot, panelMessages, registerView } from '@quirky/plugin-sdk/panel'
import { refusalMessage } from './refusal-messages.js'
import { nameOf, resourceRow } from './resource-row.js'
import { scopeOptions } from './scope-options.js'
import catalogs from './translations.json'

const LOADING_NOTICE_DELAY_MS = 200
const UNREACHABLE = "Couldn't reach Project Resources. Try again."

const { language, t } = panelMessages(catalogs, document.documentElement.lang || navigator.language)
document.documentElement.lang = language

const find = (selector) => document.querySelector(selector)
const main = find('main')
const scope = find('#scope')
const refresh = find('#refresh')
const form = find('#save-form')
const address = find('#address')
const label = find('#name')
const save = find('#save')
const feedback = find('#feedback')
const list = find('#resources')
const more = find('#more')

for (const node of [find('h1'), refresh, save, more, ...form.querySelectorAll('span')]) {
  node.textContent = t(node.textContent)
}
for (const node of [main, scope, form, list]) {
  node.setAttribute('aria-label', t(node.getAttribute('aria-label')))
}

const state = { projects: null, wanted: null, key: null, canEdit: false, items: [], cursor: null }
/** The one row being renamed or removed: `{id, kind, revision, draft, changed, operationId}`. */
let open = null
/** A retry of the same save keeps its operation ID, so a lost reply can't save twice. */
let submission = null
let reads = 0
let busy = false

function say(text, problem = false) {
  feedback.setAttribute('role', problem ? 'alert' : 'status')
  feedback.textContent = text ? t(text) : ''
}

function render() {
  form.hidden = !state.canEdit || !state.key
  more.hidden = !state.cursor
  list.replaceChildren(
    ...state.items.map((entry) =>
      resourceRow(entry, open?.id === entry.id ? open : null, {
        t,
        canEdit: state.canEdit,
        startRename: () => begin(entry, 'rename'),
        startRemove: () => begin(entry, 'remove'),
        save: () => void rename(),
        remove: () => void unlink(),
        cancel: () => close(entry.id)
      })
    )
  )
}

const rowControl = (id, selector) =>
  [...list.children].find((row) => row.dataset.resource === id)?.querySelector(selector)

function begin(entry, kind) {
  if (busy) {
    return
  }
  open = {
    id: entry.id,
    kind,
    revision: entry.revision,
    draft: entry.user.label ?? '',
    changed: false,
    operationId: crypto.randomUUID()
  }
  say('')
  render()
  rowControl(entry.id, kind === 'rename' ? 'input' : '[data-confirm]')?.focus()
}

function close(id) {
  if (busy) {
    return
  }
  open = null
  render()
  rowControl(id, 'button')?.focus()
}

function sayIfEmpty() {
  if (state.items.length === 0) {
    say(
      state.canEdit
        ? 'Nothing saved yet. Paste a link, issue or pull request address above.'
        : 'Nothing saved yet. Save resources from the desktop app on this host.'
    )
  }
}

async function read(append = false) {
  const turn = ++reads
  const { key } = state
  main.setAttribute('aria-busy', 'true')
  const notice = setTimeout(() => {
    if (turn === reads) {
      say('Loading…')
    }
  }, LOADING_NOTICE_DELAY_MS)
  let result
  try {
    result = await invoke('resources.list', {
      projectKey: key,
      ...(append ? { cursor: state.cursor } : {})
    })
  } catch {
    result = null
  } finally {
    clearTimeout(notice)
  }
  if (turn !== reads) {
    return
  }
  main.removeAttribute('aria-busy')
  if (!result?.ok) {
    if (!append) {
      Object.assign(state, { items: [], cursor: null })
      render()
    }
    say(result ? refusalMessage(result.code) : UNREACHABLE, true)
    return
  }
  const { items, nextCursor } = result.value
  const known = new Set(append ? state.items.map(({ id }) => id) : [])
  state.items = [...(append ? state.items : []), ...items.filter(({ id }) => !known.has(id))]
  state.cursor = nextCursor
  say('')
  render()
  sayIfEmpty()
}

function show(key) {
  if (state.key !== key) {
    open = null
    Object.assign(state, { key, items: [], cursor: null })
  }
  scope.value = key
  render()
  void read()
}

async function start() {
  const turn = ++reads
  main.setAttribute('aria-busy', 'true')
  let answer
  try {
    answer = await invoke('panel.projects', {})
  } catch {
    if (turn === reads) {
      main.removeAttribute('aria-busy')
      // A lost grant looks like a lost connection, so nothing read earlier stays on screen.
      Object.assign(state, { projects: null, key: null, items: [], cursor: null })
      scope.replaceChildren()
      render()
      say(UNREACHABLE, true)
    }
    return
  }
  if (turn !== reads) {
    return
  }
  state.projects = answer.projects
  state.canEdit = answer.canEdit
  scope.replaceChildren(
    ...scopeOptions(answer.projects, t).map(({ key, text }) => {
      const option = document.createElement('option')
      option.value = key
      option.textContent = text
      return option
    })
  )
  const granted = (key) => answer.projects.some((project) => project.key === key)
  const key = [state.wanted, state.key, answer.projects[0]?.key].find(granted)
  state.wanted = null
  if (key) {
    show(key)
    return
  }
  main.removeAttribute('aria-busy')
  Object.assign(state, { key: null, items: [], cursor: null })
  render()
  say('No projects are shared with this plugin. Choose them in Settings, under Plugins.')
}

/** Returns null when the reply was lost, so the caller can offer the same operation again. */
async function change(command, input) {
  if (busy || !state.key) {
    return null
  }
  const projectKey = state.key
  busy = true
  save.disabled = true
  try {
    const result = await invoke(command, { projectKey, ...input })
    return state.key === projectKey ? result : null
  } catch {
    if (state.key === projectKey) {
      say(UNREACHABLE, true)
    }
    return null
  } finally {
    busy = false
    save.disabled = false
  }
}

async function saveResource() {
  const [url, name] = [address.value.trim(), label.value.trim()]
  if (!url) {
    say(refusalMessage('invalid_address'), true)
    address.focus()
    return
  }
  const request = JSON.stringify([state.key, url, name])
  if (submission?.request !== request) {
    submission = { request, operationId: crypto.randomUUID() }
  }
  const result = await change('resources.save', {
    operationId: submission.operationId,
    target: { kind: 'url', url },
    label: name || null
  })
  if (!result) {
    return
  }
  submission = null
  if (!result.ok) {
    say(refusalMessage(result.code), true)
    return
  }
  const { status, entry } = result.value
  if (address.value.trim() === url && label.value.trim() === name) {
    address.value = ''
    label.value = ''
  }
  if (status === 'saved') {
    state.items = [entry, ...state.items.filter(({ id }) => id !== entry.id)]
    render()
    say('Saved.')
  } else {
    say('')
    feedback.textContent = t('Already saved as “{name}”.', { name: nameOf(entry) })
  }
}

/** Shows what the owning host has now and asks again, without dropping the user's text. */
function resolveConflict(current) {
  replace(current)
  Object.assign(open, {
    revision: current.revision,
    changed: true,
    operationId: crypto.randomUUID()
  })
  say('')
  render()
  rowControl(current.id, open.kind === 'rename' ? 'input' : '[data-confirm]')?.focus()
}

function replace(entry) {
  state.items = state.items.map((item) => (item.id === entry.id ? entry : item))
}

async function changeOpenRow(command, input, done) {
  const { id, revision, operationId } = open
  const result = await change(command, { operationId, id, expectedRevision: revision, ...input })
  if (!result || open?.id !== id) {
    return
  }
  if (result.ok) {
    open = null
    done(result.value)
  } else if (result.code === 'revision_conflict') {
    resolveConflict(result.current)
  } else if (result.code === 'not_found') {
    open = null
    state.items = state.items.filter((item) => item.id !== id)
    render()
    say(refusalMessage(result.code))
  } else {
    open.operationId = crypto.randomUUID()
    say(refusalMessage(result.code), true)
  }
}

const rename = () =>
  changeOpenRow('resources.rename', { label: open.draft.trim() || null }, ({ entry }) => {
    replace(entry)
    render()
    rowControl(entry.id, 'button')?.focus()
    say('Renamed.')
  })

const unlink = () =>
  changeOpenRow('resources.unlink', {}, ({ id }) => {
    state.items = state.items.filter((item) => item.id !== id)
    render()
    address.focus()
    say('Removed.')
  })

const submitOnEnter = (event) => {
  if (event.key === 'Enter' && !event.isComposing) {
    void saveResource()
  }
}
address.addEventListener('keydown', submitOnEnter)
label.addEventListener('keydown', submitOnEnter)
save.addEventListener('click', () => void saveResource())
refresh.addEventListener('click', () => void start())
more.addEventListener('click', () => void read(true))
scope.addEventListener('change', () => show(scope.value))

function want(key) {
  state.wanted = key
  if (state.projects?.some((project) => project.key === key)) {
    state.wanted = null
    show(key)
  } else if (state.projects) {
    void start()
  }
}

onPanelSlot(({ slotId, projectKey }) => {
  if (slotId === 'resources-workspace' && projectKey) {
    want(projectKey)
  }
})

registerView(
  1,
  () => ({ key: state.key, address: address.value, name: label.value }),
  (value) => {
    if (typeof value?.key !== 'string') {
      return
    }
    address.value ||= String(value.address ?? '')
    label.value ||= String(value.name ?? '')
    if (!state.wanted) {
      want(value.key)
    }
  }
)
void start()
