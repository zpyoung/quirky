import {
  invoke,
  onPanelCommand,
  onPanelHidden,
  onPanelShown,
  onPanelSlot,
  panelMessages,
  registerView
} from '@quirky/plugin-sdk/panel'
import { createCaptureReview } from './capture-review.js'
import { createAgentAccess } from './agent-access.js'
import { createCollectionNaming } from './collection-naming.js'
import { createCollectionPicking } from './collection-picking.js'
import { createFileChoosing } from './file-choosing.js'
import { createLinkedWork } from './linked-work.js'
import { element } from './panel-element.js'
import { createProjectCheck } from './project-check.js'
import { createProjectHome } from './project-home.js'
import { refusalMessage } from './refusal-messages.js'
import { nameOf } from './resource-name.js'
import { readRows } from './resource-pages.js'
import { createResourceSearch, LINK_GONE } from './resource-search.js'
import { readRoute } from '../resource-route'
import { createRowEditing, NEEDS_PURPOSE } from './row-editing.js'
import { createSaveForm } from './save-form.js'
import { createStartWork } from './start-work.js'
import { scopeOptions } from '../scope-options'
import catalogs from './translations.json'

const LOADING_NOTICE_DELAY_MS = 200
const HOME_SLOTS = ['project-home', 'project-home-menu']
const UNREACHABLE = "Couldn't reach Project Resources. Try again."

const { language, t } = panelMessages(catalogs, document.documentElement.lang || navigator.language)
document.documentElement.lang = language

const find = (selector) => document.querySelector(selector)
const option = (value, text) => element('option', { value }, text)
const main = find('main')
const scope = find('#scope')
const collections = find('#collections')
const choice = find('#collection')
const feedback = find('#feedback')
const more = find('#more')
const only = find('#only')
const desktopOnly = find('#desktop-only')

for (const node of document.querySelectorAll('h1, button, label > span, #only > span, option')) {
  node.textContent = t(node.textContent)
}
for (const node of document.querySelectorAll('[aria-label]')) {
  node.setAttribute('aria-label', t(node.getAttribute('aria-label')))
}

desktopOnly.textContent = t(
  'You can search, read and copy here. To save, edit, answer, start work or open files, use Quirky on the computer that has this project.'
)

const state = {
  projects: null,
  wanted: null,
  key: null,
  canEdit: false,
  collections: [],
  /** The Workstreams that something in this project is linked to. */
  workstreams: [],
  /** The collection being shown, or null for every saved resource. */
  collectionId: null,
  collection: null,
  /** The one resource being shown after a link or a search result was opened. */
  only: null,
  /** Shows only what needs someone, and how many that are in the whole project. */
  attention: false,
  attentionCount: 0,
  /** Shows the project's home in place of its saved resources. */
  home: false,
  /** `{key, id}` of the workspace the panel was opened from. */
  workspace: null,
  rows: [],
  cursor: null
}
/** A retry of the same save keeps its operation ID, so a lost reply can't save twice. */
let submission = null
let reads = 0
let busy = false

/** What was open in the editor when the user ran the command, until its project is shown. */
let editorChoice = null
/** Why a link did not open, until the panel has something else to show. */
let notice = null

const panel = {
  t,
  language,
  state,
  unreachable: UNREACHABLE,
  say,
  change,
  read,
  show,
  redraw: render,
  goTo,
  showAttention: (on) =>
    leaveDrafts(() => {
      search.close()
      void show(state.key, null, null, on)
    }),
  want,
  announce,
  scopes: () => scopeOptions(state.projects ?? [], t),
  leaveDrafts,
  isBusy: () => busy,
  focusSave: (input = 'content') => saveForm.focus(input),
  editors: []
}
const files = createFileChoosing(panel)
const saveForm = createSaveForm(() => void saveResource(), files)
panel.linkedWork = createLinkedWork(panel)
const rows = createRowEditing(panel, find('#resources'))
const projectCheck = createProjectCheck(panel, { ...rows.checks, render: rows.render })
const naming = createCollectionNaming(panel, find('#collection-form'))
const picking = createCollectionPicking(panel, find('#picker'))
const home = createProjectHome(panel, main, find('#home'))
const startWork = createStartWork(panel, main, find('#start'))
const agentAccess = createAgentAccess(panel, find('#agent-access'))
panel.startWork = startWork
panel.editors.push(rows, naming, picking, panel.linkedWork, home, startWork)
const search = createResourceSearch(panel, main)
createCaptureReview(panel, main)

function say(text, problem = false, values = {}) {
  feedback.setAttribute('role', problem ? 'alert' : 'status')
  feedback.textContent = text ? t(text, values) : ''
}

function render() {
  main.classList.toggle('at-home', state.home)
  find('h1').textContent = t(state.home ? 'Project home' : 'Project Resources')
  const goHomeButton = find('#go-home')
  goHomeButton.hidden = !state.key
  goHomeButton.textContent = t(state.home ? 'All resources' : 'Project home')
  const starter = find('#start-work')
  starter.hidden = !state.key
  // A paired device can only read what was started.
  starter.textContent = t(state.canEdit ? 'Start work' : 'Started work')
  starter.setAttribute('aria-pressed', String(startWork.isOpen()))
  const editing = state.canEdit && Boolean(state.key) && !state.only && !state.attention
  desktopOnly.hidden = !state.key || state.canEdit
  saveForm.show(editing, Boolean(state.collectionId))
  collections.hidden = !state.key
  find('#new-collection').hidden = !editing
  for (const id of ['#rename-collection', '#delete-collection', '#pick']) {
    find(id).hidden = !editing || !state.collection
  }
  showCollectionLinks()
  choice.replaceChildren(
    option('', t('All resources')),
    ...state.collections.map(({ id, name, size }) => option(id, `${name} (${size})`))
  )
  showProjectCopies()
  showPlace()
  search.updatePlaces()
  projectCheck.show()
  only.hidden = !state.only
  more.hidden = !state.cursor
  rows.render()
}

function showCollectionLinks() {
  const { collection } = state
  const subject = { kind: 'collection', id: collection?.id }
  const opener = find('#collection-work')
  opener.hidden = !collection || Boolean(state.only)
  const count = collection?.associations.length ?? 0
  opener.textContent = `${t('Linked work')}${count > 0 ? ` (${count})` : ''}`
  opener.setAttribute('aria-expanded', String(panel.linkedWork.isOpenFor(subject)))
  const holder = find('#collection-links')
  const part = opener.hidden ? null : panel.linkedWork.partFor(subject)
  if (holder.firstChild !== part) {
    holder.replaceChildren(...(part ? [part] : []))
  }
}

/** Every exact copy of the project, because a removed resource has no row to show them in. */
function showProjectCopies() {
  const isWhole = !state.collectionId && !state.only && !state.attention
  find('#copies').hidden = !state.key || !isWhole
  find('#all-copies').setAttribute('aria-expanded', String(rows.copies.isOpenFor(null)))
  const part = rows.copies.partFor(null)
  const holder = find('#copies-list')
  if (holder.firstChild !== part) {
    holder.replaceChildren(...(part ? [part] : []))
  }
}

function showPlace() {
  scope.value = state.key ?? ''
  choice.value = state.collectionId ?? ''
}

/** Runs `leave` unless that would drop something typed into one of the `editors`. */
function leaveDrafts(leave, editors = panel.editors) {
  const held = editors.find((editor) => editor.holdsDraft())
  if (held) {
    search.close()
    showPlace()
    say(held.problem ?? 'Save or cancel the open edit first.', true)
    held.focus()
    return
  }
  leave()
}

function sayIfEmpty() {
  if (state.rows.length > 0) {
    return
  }
  if (state.attention) {
    say('Nothing needs attention.')
  } else if (state.collectionId) {
    say(
      state.canEdit
        ? 'This collection is empty. Save something above or add what you already saved.'
        : 'This collection is empty.'
    )
  } else {
    say(
      state.canEdit
        ? 'Nothing saved yet. Paste a link, issue or pull request address above.'
        : 'Nothing saved yet. Save resources from the desktop app on this host.'
    )
  }
}

const clearRows = () => Object.assign(state, { collection: null, rows: [], cursor: null })

/** Shows what the owning host has now. Returns false if it could not, or if a later read replaced it. */
async function read({ append = false } = {}) {
  const turn = ++reads
  if (state.home) {
    agentAccess.clear()
    const shown = await home.load()
    if (shown) {
      sayNotice()
    }
    return shown
  }
  const { key, collectionId, cursor, only: one, attention } = state
  main.setAttribute('aria-busy', 'true')
  const loading = setTimeout(() => {
    if (turn === reads) {
      say('Loading…')
    }
  }, LOADING_NOTICE_DELAY_MS)
  let listed = null
  let page = null
  try {
    ;[listed, page] = await Promise.all([
      invoke('collections.list', { projectKey: key }),
      readRows(
        key,
        collectionId,
        append ? { cursor, attention } : { wanted: state.rows.length, only: one, attention }
      )
    ])
  } catch {
    page = null
  } finally {
    clearTimeout(loading)
  }
  if (turn !== reads) {
    return false
  }
  if (append && page?.code === 'invalid_cursor') {
    return read()
  }
  main.removeAttribute('aria-busy')
  if (one && (page?.code === 'not_found' || page?.value?.rows.length === 0)) {
    const wasShown = state.rows.length > 0
    state.only = null
    const shown = await read()
    if (shown && !wasShown) {
      say(LINK_GONE, true)
    }
    return shown
  }
  if (collectionId && page?.code === 'not_found') {
    if (rows.holdsDraft()) {
      rows.markGone()
    } else if (await show(key)) {
      say('This collection was deleted somewhere else.', true)
    }
    return false
  }
  const refused = [listed, page].find((result) => !result?.ok)
  if (refused !== undefined) {
    agentAccess.clear()
    if (!append) {
      clearRows()
      Object.assign(state, { collections: [], workstreams: [], attentionCount: 0 })
      render()
    }
    say(refused ? refusalMessage(refused.code) : UNREACHABLE, true)
    return false
  }
  const shown = append ? state.rows : []
  const known = new Set(shown.map(({ entry }) => entry.id))
  const loaded = [...shown, ...page.value.rows.filter(({ entry }) => !known.has(entry.id))]
  Object.assign(state, {
    collections: listed.value.items,
    workstreams: listed.value.workstreams,
    attentionCount: listed.value.attention,
    collection: page.value.collection,
    rows: rows.keepOpenRow(loaded),
    cursor: page.value.cursor
  })
  rows.resume()
  agentAccess.load(state.key)
  say('')
  render()
  sayIfEmpty()
  sayNotice()
  rows.checks.refresh()
  return true
}

function sayNotice() {
  if (notice) {
    say(notice, true)
    notice = null
  }
}

/** Shows a home, a collection or every resource, and closes what was open somewhere else. */
async function show(key, collectionId = null, one = null, attention = false, atHome = false) {
  const isShown =
    state.key === key &&
    state.collectionId === collectionId &&
    state.only === one &&
    state.attention === attention &&
    state.home === atHome
  if (!isShown) {
    if (state.key !== key) {
      Object.assign(state, { collections: [], workstreams: [], attentionCount: 0 })
      projectCheck.leave()
    }
    Object.assign(state, { key, collectionId, only: one, attention, home: atHome })
    agentAccess.clear()
    clearRows()
    rows.checks.forgetAll()
    panel.editors.forEach((editor) => editor.reset())
  }
  render()
  const shown = await read()
  if (shown) {
    await takeEditorChoice()
    startWork.resume()
  }
  return shown
}

async function takeEditorChoice() {
  const choice = editorChoice
  editorChoice = null
  if (!choice || !state.canEdit) {
    return
  }
  if (!choice.editor || choice.key !== state.key) {
    say(
      'Open a saved file on this Mac from a project shared with this plugin, then run the command again.',
      true
    )
    return
  }
  saveForm.choose('file')
  await files.fromEditor(choice.editor)
}

function goTo(key, collectionId = null, one = null) {
  const go = () => {
    search.close()
    startWork.close()
    void show(key, collectionId, one)
  }
  const isShown =
    key === state.key &&
    collectionId === state.collectionId &&
    one === state.only &&
    !state.attention &&
    !state.home &&
    !startWork.isOpen()
  if (isShown) {
    go()
  } else {
    leaveDrafts(go)
  }
}

function goHome(key) {
  const go = () => {
    search.close()
    startWork.close()
    void show(key, null, null, false, true)
  }
  if (state.home && key === state.key && !startWork.isOpen()) {
    go()
  } else {
    leaveDrafts(go)
  }
}

function announce(problem) {
  if (state.key && !main.hasAttribute('aria-busy')) {
    say(problem, true)
  } else {
    notice = problem
  }
}

function showNothing() {
  Object.assign(state, {
    key: null,
    collections: [],
    workstreams: [],
    collectionId: null,
    only: null,
    attention: false,
    attentionCount: 0
  })
  projectCheck.leave()
  agentAccess.clear()
  clearRows()
  panel.editors.forEach((editor) => editor.reset())
  render()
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
      state.projects = null
      scope.replaceChildren()
      showNothing()
      search.close()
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
    ...scopeOptions(answer.projects, t).map(({ key, text }) => option(key, text))
  )
  const granted = (place) => answer.projects.some((project) => project.key === place?.key)
  const place = [
    state.wanted,
    {
      key: state.key,
      collectionId: state.collectionId,
      only: state.only,
      attention: state.attention,
      home: state.home
    },
    { key: answer.projects[0]?.key, home: state.home }
  ].find(granted)
  state.wanted = null
  if (place) {
    rows.checks.forgetAll()
    void show(place.key, place.collectionId, place.only, place.attention, place.home).then(() => {
      search.refresh()
      panel.linkedWork.refresh()
      rows.copies.refresh()
      startWork.refresh()
    })
    return
  }
  main.removeAttribute('aria-busy')
  showNothing()
  say('No projects are shared with this plugin. Choose them in Settings, under Plugins.')
}

/** Returns null when the reply was lost, so the caller can offer the same operation again. */
async function change(command, input) {
  if (busy || !state.key) {
    return null
  }
  const { key, collectionId } = state
  const shown = () => state.key === key && state.collectionId === collectionId
  busy = true
  saveForm.setBusy(true)
  try {
    const result = await invoke(command, { projectKey: key, ...input })
    return shown() ? result : null
  } catch {
    if (shown()) {
      say(UNREACHABLE, true)
    }
    return null
  } finally {
    busy = false
    saveForm.setBusy(false)
  }
}

const NOTHING_TO_SAVE = {
  url: refusalMessage('invalid_address'),
  snippet: 'Enter the text to save.',
  file: 'Choose a file or folder first.'
}

function missingFrom({ kind, target, purpose }) {
  if (!target) {
    return { input: 'content', message: NOTHING_TO_SAVE[kind] }
  }
  return state.collectionId && !purpose ? { input: 'purpose', message: NEEDS_PURPOSE } : null
}

async function saveResource() {
  const { collectionId, collection } = state
  const draft = saveForm.read()
  const missing = missingFrom(draft)
  if (missing) {
    say(missing.message, true)
    saveForm.focus(missing.input)
    return
  }
  if (collectionId && !collection) {
    return
  }
  const input = {
    target: draft.target,
    label: draft.name || null,
    ...(collection
      ? {
          addTo: {
            collectionId,
            expectedRevision: collection.revision,
            purpose: draft.purpose
          }
        }
      : {})
  }
  const request = JSON.stringify([state.key, input])
  if (submission?.request !== request) {
    submission = { request, operationId: crypto.randomUUID() }
  }
  const result = await change('resources.save', { operationId: submission.operationId, ...input })
  if (!result) {
    return
  }
  submission = null
  // Only the collection can be missing here, and a read says so.
  if (['revision_conflict', 'not_found'].includes(result.code)) {
    if (await read()) {
      say('This collection changed somewhere else. Your text is kept. Try again.', true)
    }
    return
  }
  if (!result.ok) {
    say(refusalMessage(result.code), true)
    return
  }
  const { status, entry } = result.value
  saveForm.clear(draft)
  if (await read()) {
    saySaved(status, nameOf(entry), collection?.name)
  }
}

function saySaved(status, name, collection) {
  if (collection && status === 'saved') {
    say('Added to “{collection}”.', false, { collection })
  } else if (collection) {
    say('Added to “{collection}”. It was already saved as “{name}”.', false, { collection, name })
  } else if (status === 'saved') {
    say('Saved.')
  } else {
    say('Already saved as “{name}”.', false, { name })
  }
}

find('#show-all').addEventListener('click', () => goTo(state.key, state.collectionId))
find('#refresh').addEventListener('click', () => void start())
more.addEventListener('click', () => void read({ append: true }))
scope.addEventListener('change', () => (state.home ? goHome(scope.value) : goTo(scope.value)))
find('#start-work').addEventListener('click', () => {
  search.close()
  startWork.toggle()
})
find('#go-home').addEventListener('click', () => (state.home ? goTo(state.key) : goHome(state.key)))
choice.addEventListener('change', () => goTo(state.key, choice.value || null))
find('#new-collection').addEventListener('click', () => naming.begin('create'))
find('#rename-collection').addEventListener('click', () => naming.begin('rename'))
find('#delete-collection').addEventListener('click', () => naming.begin('delete'))
find('#all-copies').addEventListener('click', () => rows.copies.toggle(null))
find('#pick').addEventListener('click', picking.begin)
find('#collection-work').addEventListener('click', () =>
  panel.linkedWork.toggle({ kind: 'collection', id: state.collectionId })
)

function want(place) {
  if (state.projects?.some((project) => project.key === place.key)) {
    if (place.home) {
      goHome(place.key)
    } else {
      goTo(place.key, place.collectionId, place.only)
    }
  } else {
    state.wanted = place
    search.close()
    if (state.projects) {
      void start()
    }
  }
}

onPanelSlot(({ slotId, projectKey, workspaceKey, resourceId }) => {
  if (HOME_SLOTS.includes(slotId) && projectKey) {
    want({ key: projectKey, home: true })
  } else if (slotId === 'resources-workspace' && readRoute(resourceId ?? '')) {
    void search.follow(resourceId)
  } else if (slotId === 'resources-workspace' && projectKey) {
    state.workspace = workspaceKey?.startsWith('worktree:')
      ? { key: projectKey, id: workspaceKey }
      : null
    want({ key: projectKey, collectionId: projectKey === state.key ? state.collectionId : null })
  }
})

/** A paired device may lose its grant while nobody looks, so it starts over when it is seen again. */
onPanelHidden(() => {
  if (!state.canEdit) {
    reads += 1
    home.pause()
    search.pause()
    startWork.pause()
    main.removeAttribute('aria-busy')
  }
})
onPanelShown(() => {
  if (state.canEdit) {
    startWork.lookAgain()
  } else {
    void start()
  }
})

onPanelCommand((command, selection) => {
  if (command !== 'file.save') {
    return
  }
  editorChoice = { key: selection?.projectKey ?? null, editor: selection?.editor ?? null }
  if (selection) {
    const { projectKey } = selection
    want({ key: projectKey, collectionId: projectKey === state.key ? state.collectionId : null })
  } else if (state.key && !main.hasAttribute('aria-busy')) {
    void takeEditorChoice()
  }
})

registerView(
  1,
  () => ({
    key: state.key,
    collectionId: state.collectionId,
    only: state.only,
    home: state.home,
    ...home.capture(),
    query: search.capture(),
    edit: rows.capture(),
    starting: startWork.capture(),
    ...saveForm.capture()
  }),
  (value) => {
    if (typeof value?.key !== 'string') {
      return
    }
    saveForm.restore(value)
    if (!state.wanted) {
      rows.restore(value.edit)
      home.restore(value, value.key)
      startWork.restore(value.starting, value.key)
      want({
        key: value.key,
        collectionId: typeof value.collectionId === 'string' ? value.collectionId : null,
        only: typeof value.only === 'string' ? value.only : null,
        home: value.home === true
      })
      search.restore(value.query)
    }
  }
)
void start()
