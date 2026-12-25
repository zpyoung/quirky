import { groupInbox } from './group-inbox.js'
import { bindDraft } from './drafts.js'
import {
  closePanel,
  invoke,
  onPanelCommand,
  onPanelSlot,
  registerView
} from '@quirky/plugin-sdk/panel'
import { autoRefresh } from './auto-refresh.js'
import { issueDetail } from './issue-detail.js'
import { createListPane, loadList } from './list-pane.js'
import { findCaptureDestination } from './capture-button.js'
import { closeModal, modalStatus } from './modal.js'
import { quickCreate } from './quick-create.js'
import { triagePage } from './triage-page.js'
import { createWorkbench, moveThroughIssues, sideBySide } from './split-layout.js'
import { t, button, element, title, note } from './controls.js'
import { editIssue, decisions, decision, settings } from './records.js'
import { rule } from './rule.js'
import { workflows, runs, runDetail, approvalQueue } from './automation.js'

const main = document.querySelector('main')
const nav = document.querySelector('nav')
const view = document.querySelector('#view')
const scope = document.querySelector('#scope')
const feedback = document.querySelector('#feedback')
const fresh = document.querySelector('#new')
const refresh = document.querySelector('#refresh')
for (const node of [main.querySelector('strong'), refresh, fresh, feedback]) {
  node.textContent = t(node.textContent)
}
for (const node of [main, scope, nav, view]) {
  node.setAttribute('aria-label', t(node.getAttribute('aria-label')))
}
refresh.title = t(refresh.title)
const lateImport = document.createElement('div')
view.before(lateImport)
const sections = ['Issues', 'Triage', 'Decisions', 'Workflows', 'Runs', 'Reviews', 'Settings']
const historyPages = (saved) => ({
  runs: Array.isArray(saved?.runs) ? saved.runs : [],
  events: Array.isArray(saved?.events) ? saved.events : [],
  notices: Array.isArray(saved?.notices) ? saved.notices : []
})
const state = {
  key: null,
  board: false,
  page: 'Issues',
  id: '',
  filters: {},
  pages: [],
  decisionPages: [],
  history: historyPages(),
  drafts: {},
  paneWidth: 50,
  // Kept with the view: a rebuilt frame gets no second dialog command.
  quick: null
}
let session
let pending = false
let restore
let navigation
let shownDetail
let listScroll = 0
let generation = 0
function message(text, error = false) {
  const target = modalStatus() ?? feedback
  target.setAttribute('role', error ? 'alert' : 'status')
  target.textContent = text
}
function active() {
  return session?.projects.find((p) => p.key === state.key)
}
function draftKey() {
  return JSON.stringify([state.key, state.page, state.id])
}
async function perform(work) {
  if (pending) {
    return
  }
  pending = true
  main.setAttribute('aria-busy', 'true')
  view.inert = true
  nav.inert = true
  scope.disabled = true
  fresh.disabled = true
  message('')
  const timer = setTimeout(() => message(t('Waiting for the project host…')), 250)
  try {
    await work()
    if ((modalStatus() ?? feedback).textContent === t('Waiting for the project host…')) {
      message('')
    }
  } catch (error) {
    message(
      error instanceof Error ? error.message : t('Could not reach this project. Refresh to retry.'),
      true
    )
  } finally {
    clearTimeout(timer)
    pending = false
    main.removeAttribute('aria-busy')
    view.inert = false
    nav.inert = false
    scope.disabled = !session?.ready
    fresh.disabled = !session?.ready || !active()
    if (restore) {
      const next = restore
      restore = undefined
      next()
    } else {
      followNavigation()
    }
  }
}
function followNavigation() {
  if (pending || !navigation) {
    return
  }
  if (!session?.ready) {
    // The dialog shows the setup note and must still close on Escape.
    state.quick = navigation.dialog ?? state.quick
    navigation = undefined
    return
  }
  const { page, projectKey, editor, dialog, keepChosen, record } = navigation
  // the status bar only brings the tracker back; it never swaps the project the user picked
  if (keepChosen && state.key) {
    navigation = undefined
    return
  }
  if (dialog) {
    navigation = undefined
    state.quick = dialog
    perform(load)
    return
  }
  leaveQuickCreate()
  if (record) {
    navigation = undefined
    showRecord(projectKey, record)
    return
  }
  if (page === 'Edit' && editor && session.projects.some((project) => project.key === projectKey)) {
    // Seed a new draft once. Switching editors never overwrites unsent changes.
    const key = JSON.stringify([projectKey, 'Edit', ''])
    const location = [editor.path, editor.line].filter(Boolean).join(':')
    state.drafts[key] ??= { record: '', revision: '', changes: { location } }
  }
  if (projectKey && (state.key !== projectKey || projectKey.startsWith('group:'))) {
    navigation = undefined
    selectProject(projectKey)
    state.page = page
    perform(load)
    return
  }
  if (!active()) {
    scope.focus()
    return
  }
  navigation = undefined
  go(page)
}
/** Opens a record that was saved in another plugin. */
function showRecord(projectKey, { type, id }) {
  perform(async () => {
    selectProject(projectKey)
    if (type === 'view') {
      const saved = (await call('views')).find((view) => view.id === id)
      if (!saved) {
        throw new Error(t('This saved view was removed.'))
      }
      state.filters = saved.filter
    } else {
      Object.assign(state, { page: type === 'issue' ? 'Detail' : 'Decision', id })
    }
    await load()
  })
}
async function call(name, input = {}, projectKey = state.key) {
  const result =
    name === 'workflow.settings'
      ? await invoke(name, input)
      : await invoke('panel.action', {
          projectKey,
          name,
          input: JSON.parse(JSON.stringify(input))
        })
  if (!result.ok) {
    const { message: text, code, details } = result
    throw Object.assign(new Error(text), { code, reason: details?.reason })
  }
  return result.value
}
function go(page, id = '') {
  return perform(() => render(page, id))
}
function save(name, input, page, id = '') {
  return perform(async () => {
    const result = await call(name, input)
    if (name === 'decision.create') {
      state.decisionPages = []
    }
    if (name === 'comment' || name === 'decision.create' || name === 'decision.update') {
      delete state.drafts[draftKey()]
    }
    await render(page ?? state.page, page ? id : state.id)
    if (name === 'configure') {
      message(
        t('Saved {prefix} with a stale threshold of {days} days.', {
          prefix: result.prefix,
          days: result.staleDays
        })
      )
    }
  })
}
const open = (id) => go('Detail', id)
const listPane = createListPane({
  state,
  call,
  save,
  perform,
  go,
  render,
  open,
  message,
  context: () => ({
    owner: session.owner,
    project: active(),
    call,
    perform,
    render,
    message,
    drafts: state.drafts
  })
})
const workbench = createWorkbench(listPane.node, state)
const isSplit = (page) => page === 'Issues' || page === 'Detail'
const pages = {
  Issues: null,
  Triage: triagePage,
  Detail: null,
  Edit: editIssue,
  Decisions: (ctx) => decisions(ctx, state.decisionPages),
  Decision: decision,
  Settings: settings,
  Workflows: workflows,
  Rule: rule,
  Runs: (ctx) => runs(ctx, state.history),
  Run: runDetail,
  Reviews: approvalQueue
}
const parent = {
  Edit: 'Issues',
  Detail: 'Issues',
  Decision: 'Decisions',
  Rule: 'Workflows',
  Run: 'Runs'
}
function updateNav(page, summary) {
  const counts = summary.perProject[0]
  const badges = {
    Issues: counts?.openCount,
    Triage: counts?.triageCount,
    Workflows: counts?.workflowPendingCount
  }
  const shown = sections.filter((item) => item !== 'Reviews' || session.owner)
  // Buttons are reused so a refresh never takes focus off the navigation.
  if (nav.children.length !== shown.length) {
    nav.replaceChildren(...shown.map((item) => button('', () => go(item))))
  }
  shown.forEach((item, index) => {
    const label = t(item)
    const node = nav.children[index]
    const text = badges[item] ? `${label} (${badges[item]})` : label
    if (node.textContent !== text) {
      node.textContent = text
    }
    if ((parent[page] ?? page) === item) {
      node.setAttribute('aria-current', 'page')
    } else {
      node.removeAttribute('aria-current')
    }
  })
}
async function render(page, id = '') {
  generation++
  const ctx = {
    go,
    render,
    call,
    save,
    perform,
    open,
    id,
    owner: session.owner,
    reviewer: session.reviewer,
    project: active(),
    drafts: state.drafts,
    message,
    clear: () => {
      delete state.drafts[draftKey()]
    }
  }
  const from = { page: state.page, id: state.id }
  if (from.page === 'Issues' && page === 'Detail') {
    listScroll = window.scrollY
  }
  const split = isSplit(page)
  const [content, summary, list] = await Promise.all([
    page === 'Detail' ? issueDetail(ctx) : split ? null : pages[page](ctx),
    call('summary'),
    split ? loadList(call, state) : null
  ])
  updateNav(page, summary)
  state.page = page
  state.id = id
  closeModal()
  shownDetail?.dispose()
  shownDetail = page === 'Detail' ? content : undefined
  main.classList.toggle('issues-open', split)
  view.inert = false
  let shown = view
  if (split) {
    if (!workbench.node.isConnected) {
      view.replaceChildren(workbench.node)
    }
    listPane.update(list)
    workbench.show(content?.content)
    listPane.mark(id)
    shown = workbench.detail
  } else {
    view.replaceChildren(...content)
  }
  bindDraft(shown, state.drafts, draftKey())
  void ctx.onShown?.()
  if (page === 'Issues') {
    if (from.page === 'Detail') {
      if (!sideBySide()) {
        window.scrollTo(0, listScroll)
      }
      listPane.row(from.id)?.focus({ preventScroll: true })
    }
    return
  }
  shown.querySelector('h1')?.setAttribute('tabindex', '-1')
  const target = shown.querySelector('[data-autofocus]') ?? shown.querySelector('h1')
  target?.focus({ preventScroll: true })
  shown.scrollTop = 0
  if (!split || !sideBySide()) {
    window.scrollTo(0, 0)
  }
}
async function refreshShown() {
  const page = state.page
  if (pending || state.quick || !session?.ready || !active() || !view.firstChild) {
    return
  }
  if (!isSplit(page) && page !== 'Triage') {
    return
  }
  const started = generation
  const current = () => started === generation && !pending
  if (page === 'Triage') {
    const [content, summary] = await Promise.all([
      triagePage({ call, save, open }),
      call('summary')
    ])
    const text = (nodes) => nodes.map((node) => node.textContent).join('\n')
    if (current() && text(content) !== text([...view.children])) {
      const focused = view.contains(document.activeElement)
        ? document.activeElement.dataset.issue
        : undefined
      view.replaceChildren(...content)
      if (focused) {
        view.querySelector(`[data-issue="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true })
      }
      updateNav(page, summary)
    }
    return
  }
  const [list, summary] = await Promise.all([loadList(call, state), call('summary')])
  if (!current()) {
    return
  }
  listPane.update(list, true)
  listPane.mark(state.id)
  updateNav(page, summary)
  await shownDetail?.refresh(current)
}
function selectProject(key) {
  Object.assign(state, {
    key,
    page: 'Issues',
    id: '',
    filters: {},
    pages: [],
    decisionPages: [],
    history: historyPages()
  })
}
function leaveQuickCreate() {
  state.quick = null
  main.classList.remove('quick')
}
function dismissQuickCreate() {
  // Cleared first so a later restore of this view opens the tracker, not the form.
  state.quick = null
  void closePanel()
}
function showQuickCreate() {
  main.classList.add('quick')
  view.replaceChildren(
    ...quickCreate({
      selection: state.quick,
      projects: session.projects,
      drafts: state.drafts,
      call,
      close: dismissQuickCreate,
      choose: (key) => {
        state.key = key
        scope.value = key
      },
      openIssue: (key, id) => {
        leaveQuickCreate()
        selectProject(key)
        Object.assign(state, { page: 'Detail', id })
        perform(load)
      }
    })
  )
  view.querySelector('[data-autofocus]')?.focus()
}

/** Why the old tracker is still waiting, down to the record at fault. */
function importFailureNotes(failure) {
  if (!failure) {
    return []
  }
  const { reason, ref, table, row, field } = failure
  const record = [ref, table && `${table} #${row}`, field].filter(Boolean).join(' · ')
  return [
    note(t('The old tracker was not imported: {reason}', { reason })),
    ...(record ? [note(t('Record at fault: {record}', { record }))] : [])
  ]
}

async function load() {
  generation++
  session = undefined
  closeModal()
  listPane.reset()
  main.classList.remove('issues-open')
  view.replaceChildren()
  nav.replaceChildren()
  scope.removeAttribute('title')
  scope.replaceChildren()
  const [projects] = await Promise.all([invoke('panel.projects', {}), findCaptureDestination()])
  session = projects
  // Before the first import the setup screen says it; this is a later one that failed.
  lateImport.replaceChildren(...(session.ready ? importFailureNotes(session.importFailure) : []))
  const granted = new Set(session.projects.map((project) => project.key))
  for (const key of Object.keys(state.drafts)) {
    const [owner] = JSON.parse(key)
    if (owner && !granted.has(owner)) {
      delete state.drafts[key]
    }
  }
  for (const selection of session.groups) {
    granted.add(`group:${selection.id}`)
  }
  const lostSelection = state.key && !granted.has(state.key)
  if (!granted.has(state.key)) {
    selectProject(
      state.key === null && session.projects.length === 1 ? session.projects[0].key : ''
    )
  }
  if (!state.key) {
    scope.append(element('option', { value: '', disabled: true }, t('Select a project or folder')))
  }
  for (const project of session.projects) {
    const groupName = project.groups.length ? `${project.groups.join(' / ')} / ` : ''
    const suffix = project.detached
      ? t(' (detached)')
      : project.key.startsWith('folder:')
        ? t(' (folder)')
        : ''
    const duplicate = session.projects.some(
      (other) => other.key !== project.key && other.name === project.name
    )
    const label = `${groupName}${project.name}${suffix}`
    scope.append(
      element('option', { value: project.key }, duplicate ? `${label} · ${project.key}` : label)
    )
  }
  for (const selection of session.groups) {
    scope.append(element('option', { value: `group:${selection.id}` }, selection.name))
  }
  scope.value = state.key
  scope.title = scope.selectedOptions[0]?.textContent ?? ''
  if (!session.ready) {
    view.replaceChildren(
      title(t('Owner setup required')),
      ...importFailureNotes(session.importFailure),
      note(
        session.owner
          ? t(
              'Stop Quirky and all writers on the profile computer. In the Issues release folder, run node setup.mjs "$PROFILE" review with the absolute profile path. Restart Quirky after import or an explicit empty start.'
            )
          : t(
              'Ask the owner to review setup on the computer holding this profile. Refresh after setup.'
            )
      )
    )
    return
  }
  if (state.quick) {
    const preset = session.projects.find((project) => project.key === state.quick.projectKey)
    if (preset) {
      state.key = preset.key
      scope.value = preset.key
    }
    showQuickCreate()
    return
  }
  if (!state.key) {
    view.replaceChildren(
      title(t('Choose a project or folder')),
      note(
        lostSelection
          ? t(
              'Your previous selection is no longer available. Choose another project or folder above.'
            )
          : t('Select a project or folder above to view or file issues.')
      )
    )
    return
  }
  const selection = session.groups.find(({ id }) => state.key === `group:${id}`)
  if (selection) {
    const openMember = (key, id) => {
      selectProject(key)
      if (id) {
        state.page = 'Detail'
        state.id = id
      }
      perform(load)
    }
    const content = await groupInbox(
      selection,
      session.projects,
      (key) => call('inbox', {}, key),
      openMember,
      perform
    )
    view.replaceChildren(...content)
    return
  }
  await render(state.page, state.id)
}
scope.addEventListener('change', () => {
  selectProject(scope.value)
  perform(load)
})
fresh.addEventListener('click', () => go('Edit'))
refresh.addEventListener('click', () => perform(load))
document.addEventListener('keydown', (event) => {
  if (state.quick && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
    event.preventDefault()
    dismissQuickCreate()
    return
  }
  if (
    !session?.ready ||
    !active() ||
    event.isComposing ||
    event.defaultPrevented ||
    event.metaKey ||
    event.altKey ||
    event.ctrlKey ||
    state.quick ||
    event.target.closest('dialog')
  ) {
    return
  }
  if (event.key === 'Escape' && parent[state.page]) {
    event.preventDefault()
    go(parent[state.page])
  } else if (!event.target.closest('input,textarea,select,[contenteditable],[role=separator]')) {
    if (isSplit(state.page)) {
      moveThroughIssues(listPane.node, event)
    }
    if (event.key === 'n') {
      go('Edit')
    }
    if (event.key === '/') {
      event.preventDefault()
      document.querySelector('input[type=search]')?.focus()
    }
  }
})
onPanelSlot(({ slotId, projectKey, groupId, resourceId }) => {
  const [, type, id] = /^(issue|decision|view):(.+)$/.exec(resourceId ?? '') ?? []
  if (slotId === 'issues.settings') {
    navigation = { page: 'Settings' }
  } else if (slotId === 'issues.projectSettings' && projectKey) {
    navigation = { page: 'Settings', projectKey }
  } else if (slotId === 'issues.group' && groupId) {
    navigation = { page: 'Issues', projectKey: `group:${groupId}` }
  } else if (projectKey && type) {
    navigation = { record: { type, id }, projectKey }
  } else if (
    projectKey &&
    ['issues.workspace', 'issues.status', 'issues.project'].includes(slotId)
  ) {
    navigation = { page: 'Issues', projectKey, keepChosen: slotId === 'issues.status' }
  } else {
    return
  }
  followNavigation()
})
onPanelCommand((command, selection, presentation) => {
  if (command === 'newIssue' && presentation === 'dialog') {
    main.classList.add('quick')
    navigation = { dialog: selection ?? {} }
    followNavigation()
  } else if (command === 'newIssue' || command === 'showIssues') {
    navigation = {
      page: command === 'newIssue' ? 'Edit' : 'Issues',
      projectKey: selection?.projectKey,
      editor: selection?.editor
    }
    followNavigation()
  }
})
registerView(
  1,
  () => state,
  (value) => {
    const resume = () => {
      if (!value || !Object.hasOwn(pages, value.page) || !Array.isArray(value.pages)) {
        return
      }
      Object.assign(state, {
        key: value.key,
        board: value.board === true,
        page: value.page,
        id: value.id,
        filters: value.filters,
        pages: value.pages,
        decisionPages: Array.isArray(value.decisionPages) ? value.decisionPages : [],
        history: historyPages(value.history),
        drafts: value.drafts ?? {},
        paneWidth: Number(value.paneWidth) || 50,
        quick: value.quick ?? state.quick
      })
      return perform(load)
    }
    if (pending) {
      restore = resume
      return
    }
    return resume()
  }
)
autoRefresh(refreshShown)
perform(load)
