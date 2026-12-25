import {
  invoke,
  onPanelShown,
  onPanelSlot,
  panelMessages,
  registerView
} from '@quirky/plugin-sdk/panel'
import { omissionTexts } from './change-wording.js'
import { createExplorerTree } from './explorer-tree.js'
import { failureQuestion } from './failure-question.js'
import { createFailureRun } from './failure-run.js'
import { createIndexChoice } from './index-choice.js'
import { textOf } from './item-wording.js'
import { createObservedRun } from './observed-run.js'
import { element } from './panel-element.js'
import { createQueryFields, EMPTY_QUERY } from './query-fields.js'
import { queryFrom } from './question-query.js'
import { createRequirementList } from './requirement-list.js'
import { selectedCode } from './selected-code.js'
import { createSourceView } from './source-view.js'
import catalogs from './translations.json'
import { createTreeView } from './tree-view.js'

const LOADING_NOTICE_DELAY_MS = 200
/** Nothing tells the panel that a grant ended or that an index was replaced. */
const RECHECK_MS = 15_000
const UNREACHABLE = "Couldn't reach Code Intelligence. Try again."
const NOT_A_QUERY =
  "The index can't answer that. Ask what uses a capability or what it leads to, or search by name."
const REPLACED = 'The index was replaced, so this shows the current one.'
const NO_CHANGES = 'No behavioral changes were found. This doesn’t prove that nothing changed.'
const CONTEXT_GONE = 'What this was opened from is no longer available. Showing every capability.'
const MAX_HISTORY = 50
/** A saved view may take 32 KiB, and an ID in it can name long paths. */
const MAX_SAVED_BYTES = 24 * 1024

const { language, t } = panelMessages(catalogs, document.documentElement.lang || navigator.language)
document.documentElement.lang = language

const find = (selector) => document.querySelector(selector)
const option = (value, text) => element('option', { value }, text)
const main = find('main')
const scope = find('#scope')
const question = find('#question')
const feedback = find('#feedback')
const more = find('#more')
const backButton = find('#back')

const written =
  'h1, h2, button, label > span, #fault > option, #requirements option, #requirements > .about'
for (const node of document.querySelectorAll(written)) {
  // The formatter can break a long line of the page.
  node.textContent = t(node.textContent.trim().replace(/\s+/g, ' '))
}
for (const node of document.querySelectorAll('[aria-label], [placeholder]')) {
  for (const name of ['aria-label', 'placeholder']) {
    if (node.hasAttribute(name)) {
      node.setAttribute(name, t(node.getAttribute(name)))
    }
  }
}

const fields = createQueryFields(find('.parameters'), find('#resolved'), { t, changed: filter })
const state = {
  projects: [],
  key: null,
  /** Where the panel was told to go, until its project and index are open. */
  wanted: null,
  /** What a turn, a review or an owner pointed at, with the ID it is read again by, or a link. */
  context: null,
  /** The query being shown, in the terms the index answers. */
  query: null,
  cursor: null,
  plugins: [],
  /** Set while the host can't be reached, which takes away what may be shown and not the place. */
  offline: false
}
const history = []
let turns = 0

function say(text, problem = false) {
  feedback.setAttribute('role', problem ? 'alert' : 'status')
  feedback.textContent = text
}

async function ask(command, input = {}) {
  const { key } = state
  const { index } = choice.current()
  const generation = index ? { generationId: index.generationId } : {}
  try {
    const answer = await invoke(command, { projectKey: key, ...generation, ...input })
    if (key !== state.key) {
      return null
    }
    if (answer?.reason === 'generation_unavailable') {
      void recheck({ loading: true })
    }
    return answer
  } catch {
    void confirmGrant()
    return null
  }
}

const tree = createExplorerTree({
  ask,
  cancel: (target) => void askPlain('explorer.cancel', { target }),
  changed: () => {
    view.render()
    // The only answer of a selected contract stands for it, and that can still be on its way.
    requirements.selectionMoved()
  }
})
const sources = createSourceView(find('#source'), {
  t,
  ask,
  askPlain,
  say,
  back: () => view.focusFirst()
})
const view = createTreeView(find('#tree'), {
  t,
  tree,
  lines: find('#lines'),
  mark: (item) => observed.markOf(item),
  activate,
  leave: () => question.focus(),
  moved: () => {
    showPath()
    requirements.selectionMoved()
  }
})
const choice = createIndexChoice(
  { select: find('#index'), button: find('#refresh'), freshness: find('#freshness') },
  { t, ask: askPlain, say, opened: () => void openIndex() }
)

const observed = createObservedRun(
  { form: find('#observe'), root: find('#observed') },
  {
    t,
    ask,
    askPlain,
    say,
    place: chosenPlace,
    generation: () => choice.current().index?.generationId,
    changed: () => view.render(),
    back: () => view.focusFirst()
  }
)

const failures = createFailureRun(
  { form: find('#fail'), root: find('#failure') },
  {
    t,
    ask,
    askPlain,
    say,
    sources,
    question: () => {
      const item = view.selected()
      return item ? failureQuestion(tree.ancestors(item), t) : null
    },
    comparison: comparedHere,
    showChange: (id) => void showListedChange(id),
    showScenario: (scenario, back) => requirements.reveal(scenario, back),
    back: () => view.focusFirst()
  }
)

const requirements = createRequirementList(
  { offer: find('#requirements-offer'), root: find('#requirements') },
  {
    t,
    language,
    ask,
    askPlain,
    say,
    sources,
    place: () => choice.current(),
    comparison: comparedHere,
    checkIndex: () => choice.check(),
    selected: () => {
      const item = view.selected()
      return item ? selectedCode(tree.ancestors(item), t) : null
    },
    showPath: (start) => void showLinked(start),
    showRun: (run, returnTo) => void observed.open(run, returnTo),
    showChange,
    linksChanged: () => failures.linksChanged()
  }
)

/** The comparison on the screen, whose later version is the chosen index. Null when there is none. */
function comparedHere() {
  const { context } = state
  const { index } = choice.current()
  return context?.compares && context.index.generationId === index?.generationId ? context.id : null
}

/** Where the selected path starts in the code, or the contract itself when nothing answers it. */
function chosenPlace() {
  const item = view.selected()
  const path = item ? tree.ancestors(item) : []
  const from =
    path.find(({ kind }) => kind === 'handler' || kind === 'place') ??
    path.find(({ kind }) => kind === 'capability')
  return from ? { start: from.start, name: textOf(from, t).name } : null
}

/** For what belongs to a project and to none of its indexes. */
async function askPlain(command, input = {}) {
  const { key } = state
  try {
    const answer = await invoke(command, { projectKey: key, ...input })
    return key === state.key ? answer : null
  } catch {
    void confirmGrant()
    return null
  }
}

/** A lost grant looks like a lost connection, so what was read earlier only stays when it may. */
async function confirmGrant() {
  const { key } = state
  const answer = await invoke('explorer.projects', {}).catch(() => null)
  if (key !== null && key === state.key && !answer?.projects.some((one) => one.key === key)) {
    const place = answer ? null : capture()
    showNothing()
    if (place) {
      state.wanted ??= place
      state.offline = true
    }
    say(t(UNREACHABLE), true)
  }
}

/** Reads the place on screen again from the index that is there now, and keeps nothing of the old. */
async function readAgain() {
  const focused = document.activeElement !== document.body
  const place = { ...capture(), observed: null, failure: null, focused, notice: t(REPLACED) }
  if (tree.visible().length === 0) {
    // Nothing was on screen yet, so there is no choice of open items to repeat.
    place.open = null
  }
  state.wanted = place
  await openProject(place.key)
}

let checking = false

/** Asks whether what is on screen may still be shown, and takes it away when it may not. */
async function recheck({ loading = false } = {}) {
  if (checking || (!loading && state.key !== null && main.hasAttribute('aria-busy'))) {
    return
  }
  checking = true
  try {
    if (state.key === null) {
      // Quietly, since the panel already said that it has no connection.
      if (state.offline && (await invoke('explorer.projects', {}).catch(() => null))) {
        await start()
      }
      return
    }
    const { context } = state
    const { index } = choice.current()
    const turn = turns
    const answer = context?.compares
      ? await askPlain('explorer.context', { contextId: context.id })
      : await askPlain('explorer.indexes', index ? { generationId: index.generationId } : {})
    const gone = context?.compares ? answer?.status === 'unavailable' : answer?.kept === false
    if (gone && turn === turns) {
      await readAgain()
    } else if (!gone) {
      requirements.recheck()
      failures.recheck()
    }
  } finally {
    checking = false
  }
}

function showNothing() {
  turns += 1
  observed.reset()
  failures.clear()
  failures.offer(false)
  requirements.clear()
  requirements.offer(false)
  Object.assign(state, { key: null, context: null, query: null, cursor: null, plugins: [] })
  history.length = 0
  main.removeAttribute('aria-busy')
  scope.replaceChildren()
  choice.clear()
  clearResults()
  showParameters()
}

function clearResults() {
  tree.reset()
  sources.close()
  view.clear()
  more.hidden = true
}

function showPath() {
  const item = view.selected()
  const path = item ? tree.ancestors(item) : []
  find('#crumbs').replaceChildren(
    ...path.map((one, at) =>
      element(
        'li',
        {},
        element(
          'button',
          {
            type: 'button',
            class: 'quiet',
            'aria-current': at === path.length - 1 ? 'location' : null,
            click: () => {
              remember()
              view.select(one.id, { focus: true })
            }
          },
          textOf(one, t).name
        )
      )
    )
  )
  backButton.disabled = history.length === 0
}

function showParameters() {
  const { query, context, plugins } = state
  find('#tree').setAttribute(
    'aria-label',
    t(context?.compares ? 'Behavioral changes' : 'Capabilities')
  )
  more.textContent = t(context?.compares ? 'Load more changes' : 'Load more capabilities')
  fields.show(query, plugins)
  const from = find('#context')
  from.hidden = !context
  const names = {
    turn: 'Opened from a turn.',
    review: 'Opened from a review.',
    range: 'Opened from a comparison.',
    owner: 'Opened from an owner.',
    link: 'Opened from a requirement link.'
  }
  from.firstElementChild.textContent = context
    ? [t(names[context.kind]), context.label].filter(Boolean).join(' ')
    : ''
}

/** The code of a link that is shown. No list keeps it, so it is its own way back. */
const linkedPlace = () => (state.context?.kind === 'link' ? state.context.starts[0] : null)

/** Where the user is, to come back to. Null for the selection means the search box. */
function here() {
  return {
    question: question.value,
    query: state.query,
    contextId: state.context?.id ?? null,
    linked: linkedPlace(),
    open: tree.openIds(),
    selected: view.selected()?.id ?? null,
    count: tree.count(),
    scroll: scrollY
  }
}

function remember() {
  if (!state.query) {
    return
  }
  history.push(here())
  history.splice(0, history.length - MAX_HISTORY)
  backButton.disabled = false
}

const sameQuery = (a, b) =>
  JSON.stringify([a.query, a.contextId, a.linked]) ===
  JSON.stringify([b.query, b.contextId, b.linked])

async function goBack() {
  const place = history.pop()
  if (!place) {
    return
  }
  sources.close()
  if (!sameQuery(place, here())) {
    question.value = place.question
    const { contextId, linked } = place
    if (!(await showQuery(place.query, { contextId, linked, place }))) {
      return
    }
  }
  if (place.selected === null) {
    view.clear()
    question.focus()
  } else {
    view.select(place.selected, { focus: true })
  }
  scrollTo({ top: place.scroll })
}

function activate(item) {
  if (item.kind === 'source') {
    remember()
    void sources.show(item.citation)
  } else if (item.kind === 'more') {
    void tree.goOn(item)
  } else if (item.open) {
    tree.close(item)
  } else if (tree.canOpen(item)) {
    remember()
    void tree.open(item)
  }
}

function sayCount() {
  const count = tree.count()
  if (count === 0) {
    say(
      t(
        state.cursor
          ? 'Nothing yet in the part that was searched. Load more to go on.'
          : 'The index has nothing like that. Try another name or fewer filters.'
      )
    )
    return
  }
  say(
    t(state.cursor ? '{count} capabilities, and there are more.' : '{count} capabilities.', {
      count
    })
  )
}

/** Runs `work` for the newest request only, and says that it is loading when that takes a while. */
async function latest(work) {
  const turn = ++turns
  main.setAttribute('aria-busy', 'true')
  const loading = setTimeout(() => {
    if (turn === turns) {
      say(t('Loading…'))
    }
  }, LOADING_NOTICE_DELAY_MS)
  try {
    return await work(() => turn === turns)
  } finally {
    clearTimeout(loading)
    if (turn === turns) {
      main.removeAttribute('aria-busy')
    }
  }
}

/** Loads the next page of what behaves differently between the two versions of a context. */
async function loadChanges(isLatest) {
  const { context, cursor } = state
  const answer = await askPlain('explorer.changes', {
    contextId: context.id,
    ...(cursor ? { cursor } : {})
  })
  if (!isLatest()) {
    return null
  }
  if (answer?.status === 'stale' && cursor) {
    // Pages of two answers don't fit together, so the list starts over.
    clearResults()
    state.cursor = null
    return loadChanges(isLatest)
  }
  if (answer?.status !== 'ok') {
    const gone = answer?.reason === 'context_unavailable'
    if (gone) {
      clearResults()
    }
    say(t(gone ? 'This comparison is no longer available.' : UNREACHABLE), true)
    return false
  }
  state.cursor = answer.cursor
  tree.addChanges(answer.changes, omissionTexts(answer, language, t))
  more.hidden = answer.cursor === null
  view.render()
  say(
    answer.total === 0
      ? t(NO_CHANGES)
      : t('Behavioral changes: {count} of {total}', { count: tree.count(), total: answer.total })
  )
  return true
}

/** Loads the next page of the list. Null when a later request took over, as below. */
async function loadPage(isLatest) {
  if (state.context?.compares) {
    return loadChanges(isLatest)
  }
  const { text, transport, affected, entry } = state.query
  const answer = await ask('explorer.capabilities', {
    query: { text, transport, affected, entry },
    cursor: state.cursor
  })
  if (!isLatest()) {
    return null
  }
  if (answer?.status !== 'ok') {
    const gone = answer?.reason === 'generation_unavailable'
    if (gone) {
      observed.clear()
      failures.clear()
    }
    say(
      t(gone ? 'This index was replaced. Search again to use the current one.' : UNREACHABLE),
      true
    )
    return false
  }
  Object.assign(state, { cursor: answer.cursor, plugins: answer.plugins })
  tree.addCapabilities(answer.items)
  more.hidden = answer.cursor === null
  showParameters()
  view.render()
  sayCount()
  return true
}

/** False when a context is gone, which leaves the whole index to look at. */
async function readContext(contextId, isLatest) {
  const answer = await askPlain('explorer.context', { contextId })
  if (!isLatest()) {
    return null
  }
  return answer?.status === 'ok' ? { ...answer, id: contextId } : false
}

/** Shows a query, and what was open in it. False when it could not, or a later request took over. */
function showQuery(query, { contextId = null, linked = null, place = null } = {}) {
  return latest(async (isLatest) => {
    let context = linked ? { kind: 'link', id: null, starts: [linked] } : null
    if (contextId !== null) {
      context = await readContext(contextId, isLatest)
    }
    if (context === null && contextId !== null) {
      return false
    }
    if (context?.compares && context.index.generationId !== choice.current().index?.generationId) {
      // Another version was chosen, and the paths of a comparison only hold in its own.
      context = null
    }
    Object.assign(state, { query, cursor: null, context: context || null })
    requirements.comparisonMoved()
    failures.comparisonMoved()
    tree.follow(query.direction)
    clearResults()
    showParameters()
    const { index, view: wanted } = choice.current()
    if (!index) {
      say(
        t(
          wanted
            ? 'This version is not indexed yet. Build the index to explore it.'
            : 'This project has no workspace to index.'
        )
      )
      return false
    }
    if (context && context.starts.length > 0) {
      tree.showStarts(context.starts)
      view.render()
      say(t('{count} places to start from.', { count: tree.visible().length }))
    } else if (!(await loadPage(isLatest))) {
      return false
    }
    if (place) {
      while (state.cursor && tree.count() < place.count) {
        if (!(await loadPage(isLatest))) {
          return false
        }
      }
      if (place.open) {
        await tree.restore(place.open)
      }
      if (!isLatest()) {
        return false
      }
      view.select(place.selected)
    }
    if (context === false) {
      say(t(CONTEXT_GONE), true)
    }
    showPath()
    return true
  })
}

function search() {
  if (!state.key) {
    // The connection or a grant can be back, perhaps for another project than the question is about.
    void start()
    return
  }
  const query = queryFrom(question.value)
  if (!query) {
    say(t(NOT_A_QUERY), true)
    return
  }
  remember()
  // What the question says wins over a filter that is still set from before.
  const said = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== null))
  void showQuery({ ...EMPTY_QUERY, ...fields.values(), ...said })
}

function filter({ target }) {
  remember()
  const { context } = state
  // Only a list of capabilities can be narrowed, so those filters ask the whole index otherwise.
  const narrows = context && context.starts.length === 0 && !context.compares
  const kept = narrows || (context && target.id === 'direction')
  void showQuery(
    { ...EMPTY_QUERY, ...state.query, ...fields.values() },
    { contextId: kept ? context.id : null, linked: kept ? linkedPlace() : null }
  )
}

/** Shows the paths of a linked place, with a way back to what was shown before. */
async function showLinked(start) {
  remember()
  sources.close()
  question.value = ''
  const { direction } = state.query ?? EMPTY_QUERY
  if (await showQuery({ ...EMPTY_QUERY, direction }, { linked: start })) {
    view.focusFirst()
    const [{ item }] = tree.visible()
    void tree.open(item)
  }
}

/** Selects a change of the comparison. False when its list ends without it, and null when it can't tell. */
async function showChange(id) {
  const item = `change:${id}`
  remember()
  sources.close()
  const isListed = await latest(async (isLatest) => {
    while (!tree.get(item) && state.cursor) {
      if (!(await loadPage(isLatest))) {
        return null
      }
    }
    return tree.get(item) !== null
  })
  if (isListed) {
    view.select(item, { focus: true })
  }
  return isListed
}

async function showListedChange(id) {
  if ((await showChange(id)) === false) {
    say(t("This change isn't in the list of the comparison."), true)
  }
}

async function showMore() {
  const above = tree.visible().at(-1)?.item
  if (!(await latest(loadPage)) || !more.hidden) {
    return
  }
  // The button that had the keyboard is gone, so what was right above it gets it.
  if (above) {
    view.select(above.id, { focus: true })
  } else {
    view.focusFirst()
  }
}

/** Runs when an index was chosen or built. Everything on screen belonged to the last one. */
async function openIndex() {
  observed.clear()
  failures.clear()
  failures.offer(choice.current().index !== null)
  requirements.offer(true)
  requirements.reload()
  void observed.list()
  // A place that `start` has not checked yet can name a project that is no longer granted.
  const wanted = state.wanted?.key === state.key ? state.wanted : null
  state.wanted = null
  history.length = 0
  const query = wanted?.query ?? state.query ?? EMPTY_QUERY
  const contextId = wanted ? (wanted.contextId ?? null) : (state.context?.id ?? null)
  const linked = wanted ? (wanted.linked ?? null) : linkedPlace()
  if (wanted?.question !== undefined) {
    question.value = wanted.question
  }
  const place = wanted?.open ? wanted : null
  const shown = await showQuery(query, { contextId, linked, place })
  if (shown && wanted?.scroll) {
    scrollTo({ top: wanted.scroll })
  }
  // What had the keyboard is gone. Focus that went elsewhere meanwhile is not taken back.
  if (shown && wanted?.focused && document.hasFocus() && document.activeElement === document.body) {
    view.focusFirst()
  }
  // A context that is gone has said so already, and that says more.
  if (shown && wanted?.notice && feedback.getAttribute('role') !== 'alert') {
    say(wanted.notice)
  }
  if (shown && wanted?.observed) {
    observed.restore(wanted.observed)
  }
  if (shown && wanted?.failure) {
    failures.restore(wanted.failure)
  }
  // Requirements can be read without an index, which is then what they say.
  if (wanted?.requirements && wanted.key === state.key) {
    requirements.restore(wanted.requirements)
  }
  if (choice.current().index) {
    void choice.check()
  }
}

async function openProject(key) {
  // Before the project changes, so that its open questions are stopped under their own project.
  clearResults()
  observed.reset()
  failures.clear()
  failures.offer(false)
  requirements.clear()
  requirements.offer(false)
  Object.assign(state, { key, context: null, query: null, cursor: null, plugins: [] })
  scope.value = key
  history.length = 0
  const { wanted } = state
  let place = wanted?.view ?? null
  if (wanted?.contextId) {
    const context = await askPlain('explorer.context', { contextId: wanted.contextId })
    if (key !== state.key || wanted !== state.wanted) {
      return
    }
    if (context?.status === 'ok') {
      const { index, workspaceId, tree: version, starts, query } = context
      place = index ?? { workspaceId, tree: version }
      // A context without code to start from says what to look for instead.
      state.wanted = starts.length > 0 ? wanted : { ...wanted, query: { ...EMPTY_QUERY, ...query } }
    }
  }
  const label = state.projects.find((one) => one.key === key)?.label ?? ''
  if ((await choice.open(place, label)) === false && key === state.key) {
    main.removeAttribute('aria-busy')
    say(t(UNREACHABLE), true)
  }
}

async function start() {
  const turn = ++turns
  // An opening that is still on its way would take the place that this one is for.
  choice.supersede()
  main.setAttribute('aria-busy', 'true')
  const answer = await invoke('explorer.projects', {}).catch(() => null)
  if (turn !== turns) {
    return
  }
  if (!answer) {
    showNothing()
    state.offline = true
    say(t(UNREACHABLE), true)
    return
  }
  Object.assign(state, { projects: answer.projects, offline: false })
  const granted = (key) => answer.projects.some((project) => project.key === key)
  if (state.wanted && !granted(state.wanted.key)) {
    // Its question named things of a project that this panel may no longer show.
    state.wanted = null
  }
  const key = [state.wanted?.key, state.key, answer.projects[0]?.key].find(granted)
  if (!key) {
    showNothing()
    say(t('No projects are shared with this plugin. Choose them in Settings, under Plugins.'))
    return
  }
  scope.replaceChildren(...answer.projects.map((one) => option(one.key, one.label)))
  await openProject(key)
}

function capture() {
  const saved = {
    key: state.key,
    view: choice.current().view,
    mode: view.mode(),
    observed: observed.capture(),
    failure: failures.capture(),
    requirements: requirements.capture(),
    ...here()
  }
  // The deepest places go first, since opening one again takes a click.
  while (saved.open.length > 0 && JSON.stringify(saved).length > MAX_SAVED_BYTES) {
    saved.open.pop()
  }
  return saved
}

registerView(1, capture, (saved) => {
  if (!saved || typeof saved !== 'object' || typeof saved.key !== 'string' || !saved.query) {
    return
  }
  // A click on a slot came first, and says more about what the user wants now.
  state.wanted ??= { ...saved, open: Array.isArray(saved.open) ? saved.open : [] }
  setMode(saved.mode === 'diagram' ? 'diagram' : 'list')
  void start()
})
onPanelSlot(({ projectKey, workspaceKey = '', resourceId = '' }) => {
  const [, contextId] = /^context:([a-f0-9]{32})$/.exec(resourceId) ?? []
  const workspaceId = contextId ? null : workspaceKey
  if (!projectKey) {
    return
  }
  // The place to go back to can still be on its way, and says more than the workspace alone.
  const { key, view: shown } = state.wanted ?? { key: state.key, view: choice.current().view }
  const isShown = [shown?.workspaceId, shown?.askedAs].includes(workspaceId)
  if (!contextId && projectKey === key && isShown) {
    return
  }
  state.wanted = contextId
    ? { key: projectKey, contextId }
    : { key: projectKey, view: workspaceId ? { workspaceId, tree: 'working' } : null }
  void start()
})
onPanelShown(() => {
  if (!state.key) {
    void start()
    return
  }
  void observed.list()
  if (choice.current().index) {
    void choice.check()
  }
})

function setMode(mode) {
  view.setMode(mode)
  find('#view-list').setAttribute('aria-pressed', String(mode === 'list'))
  find('#view-diagram').setAttribute('aria-pressed', String(mode === 'diagram'))
}

find('#search').addEventListener('submit', (event) => {
  event.preventDefault()
  search()
})
question.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    remember()
    view.focusFirst()
  }
})
scope.addEventListener('change', () => {
  state.wanted = null
  void openProject(scope.value)
})
more.addEventListener('click', () => void showMore())
find('#leave-context').addEventListener('click', () => {
  remember()
  void showQuery(state.query)
})
find('#view-list').addEventListener('click', () => setMode('list'))
find('#view-diagram').addEventListener('click', () => setMode('diagram'))
backButton.addEventListener('click', () => void goBack())
main.addEventListener('keydown', (event) => {
  const back = event.key === 'Escape' || (event.key === 'ArrowLeft' && event.altKey)
  // Both keys already mean something in a text field.
  if (back && !event.target.closest?.('input, select, textarea')) {
    event.preventDefault()
    void goBack()
  }
})

setInterval(() => void recheck(), RECHECK_MS)
void start()
