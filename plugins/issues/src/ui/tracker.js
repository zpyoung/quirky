import { invoke, registerView } from '@quirky/plugin-sdk/panel'
import {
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
  statuses,
  priorities,
  kinds,
  details,
  split
} from './controls.js'
import { editIssue, issueDetail, decisions, decision, settings } from './records.js'
import { workflows, rule, runs, runDetail, approvalQueue } from './automation.js'

const main = document.querySelector('main')
const nav = document.querySelector('nav')
const view = document.querySelector('#view')
const scope = document.querySelector('#scope')
const feedback = document.querySelector('#feedback')
const fresh = document.querySelector('#new')
const refresh = document.querySelector('#refresh')
const sections = ['Issues', 'Triage', 'Decisions', 'Workflows', 'Runs', 'Reviews', 'Settings']
const state = { key: '', page: 'Issues', id: '', filters: {}, pages: [], drafts: {} }
let session
let pending = false
let restore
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
function preserve() {
  for (const editor of view.querySelectorAll('form[data-draft]')) {
    state.drafts[draftKey()] = Object.fromEntries(new FormData(editor))
  }
}
view.addEventListener('input', preserve)
view.addEventListener('change', preserve)
function restoreDraft() {
  const values = state.drafts[draftKey()]
  if (!values) {
    return
  }
  for (const control of view.querySelectorAll('form[data-draft] [name]')) {
    if (typeof values[control.name] === 'string') {
      control.value = values[control.name]
    }
  }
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
  const timer = setTimeout(() => message('Waiting for the project host…'), 250)
  try {
    await work()
    if (feedback.textContent === 'Waiting for the project host…') {
      message('')
    }
  } catch (error) {
    message(
      error instanceof Error ? error.message : 'Could not reach this project. Refresh to retry.',
      true
    )
  } finally {
    clearTimeout(timer)
    pending = false
    main.removeAttribute('aria-busy')
    view.inert = false
    nav.inert = false
    scope.disabled = !session?.ready
    fresh.disabled = !session?.ready
    if (restore) {
      const next = restore
      restore = undefined
      next()
    }
  }
}
async function call(name, input = {}) {
  const result =
    name === 'workflow.settings'
      ? await invoke(name, input)
      : await invoke('panel.action', {
          projectKey: state.key,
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
    await call(name, input)
    delete state.drafts[draftKey()]
    await render(page ?? state.page, page ? id : state.id)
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
      field('text', 'Search', filter.text, { type: 'search', placeholder: 'Title, ID or text' }),
      field('status', 'Status', choice(filter, 'status'), { choices: all(statuses, 'Any status') }),
      field('kind', 'Kind', choice(filter, 'kind'), { choices: all(kinds, 'Any kind') }),
      field('priority', 'Priority', choice(filter, 'priority'), {
        choices: all(priorities, 'Any priority')
      }),
      primary('Apply'),
      button('Clear', () => listPage({}))
    ),
    details(
      'More filters and saved views',
      group(
        'fields',
        field('label', 'Labels', filter.label?.join(', ')),
        field('filedBy', 'Filed by', choice(filter, 'filedBy'), {
          choices: all(['agent', 'human'], 'Anyone')
        }),
        field('ready', 'Ready only', 'yes', { type: 'checkbox', checked: filter.readyOnly })
      ),
      group(
        'actions',
        views.map((v) =>
          group(
            'actions',
            button(v.name, () => listPage(v.filter)),
            button(`Remove ${v.name}`, () => save('view.delete', { id: v.id }))
          )
        )
      )
    )
  )
  const saveFilter = form(
    ({ name }) => save('view.save', { name, filter }),
    group(
      'fields',
      field('name', 'Save current filters as', '', { required: true, maxlength: 80 }),
      primary('Save view')
    )
  )
  const claim = button('Claim next ready issue', () =>
    perform(async () => {
      const { issue } = await call('claim')
      if (issue) {
        await render('Detail', issue.id)
      } else {
        message('No ready issues to claim.')
      }
    })
  )
  const pages = group('actions')
  if (state.pages.length) {
    pages.append(
      button('Newer', () => {
        state.pages.pop()
        go('Issues')
      })
    )
  }
  if (result.before) {
    pages.append(
      button('Older', () => {
        state.pages.push(result.before)
        go('Issues')
      })
    )
  }
  return [
    toolbar,
    group('bar', details('Save this view', saveFilter), claim),
    result.items.length
      ? group(
          'list',
          result.items.map((item) => issueRow(item, open))
        )
      : empty('No issues here. Change filters or file a new issue.'),
    pages
  ]
}
async function triage() {
  const data = await call('triage')
  return [
    group(
      'bar',
      title('Needs triage'),
      button('Mark seen', () => save('seen', {}))
    ),
    data.items.length
      ? group(
          'list',
          data.items.map(({ issue, stale, duplicateHint }) =>
            issueRow(
              issue,
              open,
              [stale ? 'Stale' : '', ...duplicateHint.map((d) => `Possible duplicate of ${d.id}`)]
                .filter(Boolean)
                .join(' · ')
            )
          )
        )
      : empty('Triage is clear.'),
    heading('Changed by agents'),
    data.changedByAgents.length
      ? group(
          'list',
          data.changedByAgents.map(({ issue, activity }) => issueRow(issue, open, activity.type))
        )
      : note('No unseen changes.')
  ]
}
const pages = {
  Issues: list,
  Triage: triage,
  Detail: issueDetail,
  Edit: editIssue,
  Decisions: decisions,
  Decision: decision,
  Settings: settings,
  Workflows: workflows,
  Rule: rule,
  Runs: runs,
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
        const node = button(badges[item] ? `${item} (${badges[item]})` : item, () => go(item))
        if ((parent[page] ?? page) === item) {
          node.setAttribute('aria-current', 'page')
        }
        return node
      })
  )
  state.page = page
  state.id = id
  view.replaceChildren(...content)
  restoreDraft()
  view.querySelector('h1')?.setAttribute('tabindex', '-1')
  view.inert = false
  const target = view.querySelector('[data-autofocus]') ?? view.querySelector('h1')
  target?.focus({ preventScroll: true })
  window.scrollTo(0, 0)
}
async function load() {
  session = undefined
  view.replaceChildren()
  nav.replaceChildren()
  scope.replaceChildren()
  session = await invoke('panel.projects', {})
  for (const project of session.projects) {
    const groupName = project.groups.length ? `${project.groups.join(' / ')} / ` : ''
    const suffix = project.detached
      ? ' (detached)'
      : project.key.startsWith('folder:')
        ? ' (folder)'
        : ''
    scope.append(element('option', { value: project.key }, `${groupName}${project.name}${suffix}`))
  }
  if (!active()) {
    Object.assign(state, {
      key: session.projects[0].key,
      page: 'Issues',
      id: '',
      filters: {},
      pages: [],
      drafts: {}
    })
  }
  scope.value = state.key
  if (!session.ready) {
    view.replaceChildren(
      title('Owner setup required'),
      note(
        session.owner
          ? 'Stop Quirky and all writers on the profile computer. In the Issues release folder, run node setup.mjs "$PROFILE" review with the absolute profile path. Restart Quirky after import or an explicit empty start.'
          : 'Ask the owner to review setup on the computer holding this profile. Refresh after setup.'
      )
    )
    return
  }
  await render(state.page, state.id)
}
scope.addEventListener('change', () => {
  Object.assign(state, { key: scope.value, page: 'Issues', id: '', filters: {}, pages: [] })
  perform(load)
})
fresh.addEventListener('click', () => go('Edit'))
refresh.addEventListener('click', () => perform(load))
document.addEventListener('keydown', (event) => {
  if (
    !session?.ready ||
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
        page: value.page,
        id: value.id,
        filters: value.filters,
        pages: value.pages,
        drafts: value.drafts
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
