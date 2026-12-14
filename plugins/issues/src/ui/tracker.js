import { groupInbox } from './group-inbox.js'
import { issueBoard, layoutPicker } from './board.js'
import { bindDraft } from './drafts.js'
import { invoke, onPanelCommand, onPanelSlot, registerView } from '@quirky/plugin-sdk/panel'
import {
  t,
  button,
  group,
  element,
  form,
  field,
  primary,
  heading,
  note,
  title,
  empty,
  issueRow,
  pageControls,
  statuses,
  words,
  priorities,
  kinds,
  details,
  split
} from './controls.js'
import { editIssue, issueDetail, decisions, decision, settings } from './records.js'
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
  drafts: {}
}
let session
let pending = false
let restore
let navigation
function message(text, error = false) {
  feedback.setAttribute('role', error ? 'alert' : 'status')
  feedback.textContent = text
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
    if (feedback.textContent === t('Waiting for the project host…')) {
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
    navigation = undefined
    return
  }
  const { page, projectKey, editor } = navigation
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
    throw new Error(result.message)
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
const all = (items, label) => [['', label], ...items]
const choice = (filter, key) => filter[key]?.[0] ?? ''
function listPage(filter) {
  state.filters = filter
  state.pages = []
  return go('Issues')
}
async function list() {
  const filter = state.filters
  const [result, views] = await Promise.all([
    call('inbox', { ...filter, before: state.pages.at(-1) }),
    call('views')
  ])
  const toolbar = form(
    (values) => {
      const next = {}
      for (const key of ['status', 'kind', 'priority', 'filedBy']) {
        if (values[key]) {
          next[key] = [values[key]]
        }
      }
      if (values.label) {
        next.label = split(values.label)
      }
      if (values.text) {
        next.text = values.text
      }
      if (values.ready) {
        next.readyOnly = true
      }
      listPage(next)
    },
    group(
      'fields',
      field('text', t('Search'), filter.text, {
        type: 'search',
        placeholder: t('Title, ID or text')
      }),
      field('status', t('Status'), choice(filter, 'status'), {
        choices: all(statuses, t('Any status'))
      }),
      field('kind', t('Kind'), choice(filter, 'kind'), { choices: all(kinds, t('Any kind')) }),
      field('priority', t('Priority'), choice(filter, 'priority'), {
        choices: all(priorities, t('Any priority'))
      }),
      primary(t('Apply')),
      button(t('Clear'), () => listPage({}))
    ),
    details(
      t('More filters and saved views'),
      group(
        'fields',
        field('label', t('Labels'), filter.label?.join(', ')),
        field('filedBy', t('Filed by'), choice(filter, 'filedBy'), {
          choices: all(['agent', 'human'], t('Anyone'))
        }),
        field('ready', t('Ready only'), 'yes', { type: 'checkbox', checked: filter.readyOnly })
      ),
      group(
        'actions',
        views.map((v) =>
          group(
            'actions',
            button(v.name, () => listPage(v.filter)),
            button(t('Remove {name}', { name: v.name }), () => save('view.delete', { id: v.id }))
          )
        )
      )
    )
  )
  const saveFilter = form(
    ({ name }) => save('view.save', { name, filter }),
    group(
      'fields',
      field('name', t('Save current filters as'), '', { required: true, maxlength: 80 }),
      primary(t('Save view'))
    )
  )
  const claim = button(t('Claim next ready issue'), () =>
    perform(async () => {
      const { issue } = await call('claim')
      if (issue) {
        await render('Detail', issue.id)
      } else {
        message(t('No ready issues to claim.'))
      }
    })
  )
  const layout = layoutPicker(state.board, (board) => {
    state.board = board
    go('Issues')
  })
  const move = (issue, status, cancelReason) =>
    perform(async () => {
      await call('update', { id: issue.id, ifRevision: issue.revision, status, cancelReason })
      await render('Issues', '')
      message(t('Moved {id} to {status}.', { id: issue.id, status: words(status) }))
      const moved = [...view.querySelectorAll('[data-issue]')].find(
        (title) => title.dataset.issue === issue.uid
      )
      const target = moved ?? view.querySelector('[aria-pressed="true"]')
      target?.focus()
    })
  return [
    toolbar,
    group('bar', layout, details(t('Save this view'), saveFilter), claim),
    state.board
      ? issueBoard(result.items, open, move)
      : result.items.length
        ? group(
            'list',
            result.items.map((item) => issueRow(item, open))
          )
        : empty(t('No issues here. Change filters or file a new issue.')),
    pageControls(state.pages, result.before, () => go('Issues'))
  ]
}
async function triage() {
  const data = await call('triage')
  return [
    group(
      'bar',
      title(t('Needs triage')),
      button(t('Mark seen'), () => save('seen', {}))
    ),
    data.items.length
      ? group(
          'list',
          data.items.map(({ issue, stale, duplicateHint }) =>
            issueRow(
              issue,
              open,
              [
                stale ? t('Stale') : '',
                ...duplicateHint.map((d) => t('Possible duplicate of {id}', { id: d.id }))
              ]
                .filter(Boolean)
                .join(' · ')
            )
          )
        )
      : empty(t('Triage is clear.')),
    heading(t('Changed by agents')),
    data.changedByAgents.length
      ? group(
          'list',
          data.changedByAgents.map(({ issue, activity }) => issueRow(issue, open, t(activity.type)))
        )
      : note(t('No unseen changes.'))
  ]
}
const pages = {
  Issues: list,
  Triage: triage,
  Detail: issueDetail,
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
async function render(page, id = '') {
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
    message,
    clear: () => {
      delete state.drafts[draftKey()]
    }
  }
  const [content, summary] = await Promise.all([pages[page](ctx), call('summary')])
  const counts = summary.perProject[0]
  const badges = {
    Issues: counts?.openCount,
    Triage: counts?.triageCount,
    Workflows: counts?.workflowPendingCount
  }
  nav.replaceChildren(
    ...sections
      .filter((item) => item !== 'Reviews' || session.owner)
      .map((item) => {
        const label = t(item)
        const node = button(badges[item] ? `${label} (${badges[item]})` : label, () => go(item))
        if ((parent[page] ?? page) === item) {
          node.setAttribute('aria-current', 'page')
        }
        return node
      })
  )
  state.page = page
  state.id = id
  view.replaceChildren(...content)
  bindDraft(view, state.drafts, draftKey())
  void ctx.onShown?.()
  view.querySelector('h1')?.setAttribute('tabindex', '-1')
  view.inert = false
  const target = view.querySelector('[data-autofocus]') ?? view.querySelector('h1')
  target?.focus({ preventScroll: true })
  window.scrollTo(0, 0)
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
async function load() {
  session = undefined
  view.replaceChildren()
  nav.replaceChildren()
  scope.removeAttribute('title')
  scope.replaceChildren()
  session = await invoke('panel.projects', {})
  const granted = new Set(session.projects.map((project) => project.key))
  for (const key of Object.keys(state.drafts)) {
    if (!granted.has(JSON.parse(key)[0])) {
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
  if (
    !session?.ready ||
    !active() ||
    event.isComposing ||
    event.defaultPrevented ||
    event.metaKey ||
    event.altKey ||
    event.ctrlKey
  ) {
    return
  }
  if (event.key === 'Escape' && parent[state.page]) {
    event.preventDefault()
    go(parent[state.page])
  } else if (!event.target.closest('input,textarea,select,[contenteditable]')) {
    if (event.key === 'n') {
      go('Edit')
    }
    if (event.key === '/') {
      event.preventDefault()
      document.querySelector('input[type=search]')?.focus()
    }
  }
})
onPanelSlot(({ slotId, projectKey, groupId }) => {
  if (slotId === 'issues.settings') {
    navigation = { page: 'Settings' }
  } else if (slotId === 'issues.projectSettings' && projectKey) {
    navigation = { page: 'Settings', projectKey }
  } else if (slotId === 'issues.group' && groupId) {
    navigation = { page: 'Issues', projectKey: `group:${groupId}` }
  } else if (
    projectKey &&
    ['issues.workspace', 'issues.status', 'issues.project'].includes(slotId)
  ) {
    navigation = { page: 'Issues', projectKey }
  } else {
    return
  }
  followNavigation()
})
onPanelCommand((command, selection) => {
  if (command === 'newIssue' || command === 'showIssues') {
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
        drafts: value.drafts ?? {}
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
perform(load)
