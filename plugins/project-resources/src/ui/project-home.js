import { copyText } from '@quirky/plugin-sdk/copy-text'
import { invoke } from '@quirky/plugin-sdk/panel'
import { ORIGIN_PROBLEMS } from './capture-description.js'
import { createHandoffNote } from './handoff-note.js'
import { homePinRow } from './home-pin-row.js'
import { sectionRow } from './home-section-rows.js'
import { createLivePins } from './live-pins.js'
import { button, element } from './panel-element.js'
import { refusalMessage } from './refusal-messages.js'
import { createSourceChecks } from './source-checks.js'
import { createWorkspacePresets } from './workspace-presets.js'

const PAGE = 50
const MAX_PAGE = 100
const SLOW_MS = 200
/** Requests that wait for other owners: for the shown home, and with those of the ones left. */
const OPEN_READS = 2
const MAX_OPEN_READS = 4

const SHELVES = {
  pins: { title: 'Pins', empty: 'Nothing pinned yet. Pin a saved resource to keep it here.' },
  documentation: { title: 'Documentation', empty: 'No documentation pinned.' },
  dashboards: { title: 'Dashboards', empty: 'No dashboards pinned.' },
  snippets: { title: 'Snippets', empty: 'No snippets pinned.' }
}
const NOT_READ = "Not available. Quirky couldn't read this here."
const SECTIONS = {
  decisions: { title: 'Waiting for you', empty: 'Nothing is waiting for you.', off: NOT_READ },
  workstreams: {
    title: 'Open Workstreams',
    empty: 'No open Workstreams.',
    off: "Not available. Workstreams is off, has no access to this project or didn't answer."
  },
  sessions: { title: 'Open sessions', empty: 'No agent sessions are open.', off: NOT_READ },
  runs: {
    title: 'Recent runs and outputs',
    empty: 'No pipeline has run here.',
    off: "Not available. Pipelines is off, has no access to this project or didn't answer."
  }
}
const PARTS = { ...SHELVES, ...SECTIONS }
const ORDER_CHANGED = 'The order changed somewhere else. Check it and move this again.'

const unanswered = () => ({ state: 'unavailable', checkedAt: Date.now(), items: [], total: 0 })

/** Where one project starts: its pins and its handoff note first, then what other owners say. */
export function createProjectHome(panel, main, root) {
  const { t, language, state, say, change } = panel
  const time = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
  const note = createHandoffNote(panel)
  const home = {
    /** False until this project's home was read, and again when it can't be. */
    isRead: false,
    layout: { compact: false, collapsed: [] },
    /** Of the pins' order. */
    revision: 1,
    pins: [],
    total: 0,
    cursor: null,
    arranging: false
  }
  /** `{loading, answer}` for each owner that was asked. A new question replaces the object. */
  const asked = new Map()
  /** The items being opened, so a second press can't open one twice. */
  const opening = new Set()
  let reads = 0
  /** Changes with every load, so a reply for an earlier one is dropped. */
  let turn = 0
  let queue = []
  /** The turn of each request that no owner has answered yet. */
  const running = []
  /** The turn whose grant was checked again after an owner failed. */
  let confirmed = 0
  let expiry
  let unsavedLayouts = 0
  let lastLayout = Promise.resolve()

  const checks = createSourceChecks(
    {
      ...panel,
      state: {
        get key() {
          return state.key
        },
        get rows() {
          return home.pins
        }
      }
    },
    { render: () => drawShelves(), ask: () => {} }
  )

  const isLive = () => home.layout.updates !== 'off'
  const at = (moment) => time.format(moment)
  const presets = createWorkspacePresets(panel, { at, isLive })
  const live = createLivePins(panel, { at, isOn: isLive })
  const restartLive = () => {
    live.restart()
    presets.restartLive()
  }

  const compact = button(t('Compact'), 'compact', () =>
    writeLayout({ ...home.layout, compact: !home.layout.compact })
  )
  const updates = button(t('Keep pins updated'), 'updates', () => {
    const { updates: _off, ...layout } = home.layout
    writeLayout(isLive() ? { ...layout, updates: 'off' } : layout)
    restartLive()
  })
  const arrange = button(t('Arrange pins'), 'arrange', () => {
    home.arranging = !home.arranging
    draw()
  })
  const more = button('', 'more-pins', () => void loadMore())
  const parts = new Map(
    Object.keys(PARTS).map((name) => {
      const title = t(PARTS[name].title)
      const id = `home-${name}`
      const toggle = button(title, `part:${name}`, () => fold(name), {
        class: 'quiet',
        'aria-controls': id
      })
      const body = element('div', { id })
      const node = element(
        'section',
        { 'data-part': name, 'aria-label': title },
        element('h2', {}, toggle),
        body
      )
      return [name, { toggle, body, node }]
    })
  )
  const nodesOf = (group) => Object.keys(group).map((name) => parts.get(name).node)
  root.append(
    element(
      'div',
      { class: 'actions', role: 'group', 'aria-label': t('Layout') },
      compact,
      updates,
      arrange
    ),
    note.node,
    presets.node,
    ...nodesOf(SHELVES),
    more,
    ...nodesOf(SECTIONS)
  )

  const controlNamed = (name) =>
    [...root.querySelectorAll('[data-control]')].find((node) => node.dataset.control === name)
  const focus = (...names) =>
    names
      .map(controlNamed)
      .find((node) => node && !node.disabled)
      ?.focus()
  const isCollapsed = (name) => home.layout.collapsed.includes(name)

  /** Redraws a part. Focus stays on its control, or goes to the part when that is gone. */
  function drawPart(name, contents) {
    const { toggle, body } = parts.get(name)
    const active = document.activeElement
    const held = body.contains(active) ? active.dataset.control : null
    const collapsed = isCollapsed(name)
    toggle.setAttribute('aria-expanded', String(!collapsed))
    body.hidden = collapsed
    body.replaceChildren(...(collapsed ? [] : contents()))
    if (held) {
      focus(held, `part:${name}`)
    }
  }

  const list = (name, rows) => element('ul', { 'aria-label': t(PARTS[name].title) }, ...rows)
  const hint = (text, attributes = {}) => element('p', { class: 'hint', ...attributes }, t(text))

  function shelfContents(name) {
    const pins = home.pins.filter(({ shelf }) => shelf === name)
    if (pins.length > 0) {
      return [
        list(
          name,
          pins.map((pin) => homePinRow(pin, pinView))
        )
      ]
    }
    return [hint(home.cursor ? 'None among the pins loaded so far.' : SHELVES[name].empty)]
  }

  function drawShelves() {
    live.keep(home.pins)
    Object.keys(SHELVES).forEach((name) => drawPart(name, () => shelfContents(name)))
    more.hidden = !home.cursor
    more.textContent = t('Load more pins ({shown} of {total} shown)', {
      shown: home.pins.length,
      total: home.total
    })
  }

  function sectionContents(name) {
    const { loading, answer } = asked.get(name) ?? { loading: true, answer: null }
    if (!answer) {
      return [hint('Checking…')]
    }
    const { state: found, items, total, checkedAt } = answer
    const checked = loading ? t('Checking…') : t('Checked {time}', { time: time.format(checkedAt) })
    const known = [
      total > items.length ? t('{shown} of {total} shown', { shown: items.length, total }) : null,
      checked
    ]
    return [
      found === 'unavailable' ? hint(SECTIONS[name].off, { 'data-state': found }) : null,
      found === 'partial'
        ? hint("Some of this couldn't be checked, so it may not be complete.", {
            'data-state': found
          })
        : null,
      found === 'ready' && items.length === 0
        ? hint(SECTIONS[name].empty, { 'data-state': 'empty' })
        : null,
      items.length > 0
        ? list(
            name,
            items.map((item) => sectionRow(name, item, checkedAt, sectionView))
          )
        : null,
      element('p', { class: 'meta', 'data-coverage': '' }, known.filter(Boolean).join(' · '))
    ].filter(Boolean)
  }

  const drawSection = (name) => drawPart(name, () => sectionContents(name))

  function draw() {
    root.classList.toggle('compact', home.layout.compact)
    compact.setAttribute('aria-pressed', String(home.layout.compact))
    updates.setAttribute('aria-pressed', String(isLive()))
    arrange.setAttribute('aria-pressed', String(home.arranging))
    arrange.hidden = !state.canEdit
    root.hidden = !state.home || !home.isRead
    drawShelves()
    Object.keys(SECTIONS).forEach(drawSection)
  }

  /** Drops every answer that is still on its way. */
  function pause() {
    reads += 1
    turn += 1
    queue = []
    presets.pause()
  }

  /** Leaves nothing of what was read, because a lost grant looks like a lost connection. */
  function forget() {
    pause()
    asked.clear()
    clearTimeout(expiry)
    live.keep([])
    main.removeAttribute('aria-busy')
    Object.assign(home, { isRead: false, pins: [], total: 0, cursor: null, revision: 1 })
  }

  function lose(reply) {
    forget()
    presets.forget()
    note.show(null)
    draw()
    say(reply ? refusalMessage(reply.code) : panel.unreachable, true)
  }

  const rowsOf = ({ items, health }) =>
    items.map(({ entry, shelf }) => ({
      entry,
      shelf,
      health: health.find(({ id }) => id === entry.id) ?? null
    }))

  const askHome = (input) =>
    invoke('home.read', { projectKey: state.key, ...input }).catch(() => null)

  /** Reads what the home itself keeps. Returns false if that failed or something replaced it. */
  async function read() {
    const at = ++reads
    main.setAttribute('aria-busy', 'true')
    const slow = setTimeout(() => say('Loading…'), SLOW_MS)
    const limit = Math.min(Math.max(home.pins.length, PAGE), MAX_PAGE)
    const reply = await askHome({ limit })
    clearTimeout(slow)
    if (at !== reads) {
      return false
    }
    main.removeAttribute('aria-busy')
    if (!reply?.ok) {
      lose(reply)
      return false
    }
    const { layout, order, pins } = reply.value
    const wasLive = isLive()
    Object.assign(home, {
      isRead: true,
      layout: unsavedLayouts > 0 ? home.layout : layout,
      revision: order.revision,
      pins: rowsOf(pins),
      total: pins.total,
      cursor: pins.nextCursor
    })
    note.show(reply.value.note)
    say('')
    draw()
    if (wasLive !== isLive()) {
      restartLive()
    }
    return true
  }

  async function load() {
    turn += 1
    queue = []
    if (!(await read())) {
      return false
    }
    checks.forgetAll()
    checks.refresh()
    live.refresh()
    void presets.load()
    Object.keys(SECTIONS)
      .filter((name) => !isCollapsed(name))
      .forEach(ask)
    return true
  }

  async function loadMore() {
    // A running read answers with the pages that are shown, and this would drop it.
    if (main.hasAttribute('aria-busy')) {
      return false
    }
    const at = ++reads
    const reply = await askHome({ limit: PAGE, cursor: home.cursor })
    if (at !== reads) {
      return false
    }
    if (reply?.code === 'invalid_cursor') {
      return read()
    }
    if (!reply?.ok) {
      lose(reply)
      return false
    }
    const { pins } = reply.value
    const known = new Set(home.pins.map(({ entry }) => entry.id))
    const added = rowsOf(pins).filter(({ entry }) => !known.has(entry.id))
    home.pins.push(...added)
    Object.assign(home, { total: pins.total, cursor: pins.nextCursor })
    drawShelves()
    checks.refresh()
    return true
  }

  function ask(name) {
    asked.set(name, { loading: true, answer: asked.get(name)?.answer ?? null })
    if (!queue.includes(name)) {
      queue.push(name)
    }
    drawSection(name)
    askNext()
  }

  function askNext() {
    const ofThisTurn = () => running.filter((at) => at === turn).length
    while (queue.length > 0 && running.length < MAX_OPEN_READS && ofThisTurn() < OPEN_READS) {
      void askOwner(queue.shift(), turn)
    }
  }

  async function askOwner(name, at) {
    const question = asked.get(name)
    running.push(at)
    const reply = await invoke('home.section', { projectKey: state.key, section: name }).catch(
      () => null
    )
    running.splice(running.indexOf(at), 1)
    // Whatever failed takes the place of an older answer, which could be wrong by now.
    if (at === turn && asked.get(name) === question) {
      asked.set(name, { loading: false, answer: reply?.ok ? reply.value : unanswered() })
      watchExpiry()
      drawSection(name)
      if (!reply?.ok) {
        void confirmAccess(at)
      }
    }
    askNext()
  }

  /** Tells a slow or broken owner from a project that was taken away, which leaves nothing shown. */
  async function confirmAccess(at) {
    if (confirmed === at) {
      return
    }
    confirmed = at
    const reply = await askHome({ limit: 1 })
    if (at === turn && !reply?.ok) {
      lose(reply)
    }
  }

  /** Draws the runs again when a verification runs out, so an old one never reads as current. Ask
   *  before drawing: one that ends in between, or a timer that is early, would stay as drawn. */
  function watchExpiry() {
    clearTimeout(expiry)
    const ends = (asked.get('runs')?.answer?.items ?? [])
      .map(({ verification }) => verification?.validUntil)
      .filter((end) => end > Date.now())
    if (ends.length > 0) {
      expiry = setTimeout(
        () => {
          watchExpiry()
          drawSection('runs')
        },
        Math.min(...ends) - Date.now()
      )
    }
  }

  function fold(name) {
    const collapsed = isCollapsed(name)
      ? home.layout.collapsed.filter((other) => other !== name)
      : [...home.layout.collapsed, name]
    writeLayout({ ...home.layout, collapsed })
    if (Object.hasOwn(SECTIONS, name) && !isCollapsed(name) && !asked.has(name)) {
      ask(name)
    }
  }

  /** Shown at once and saved in order. A paired device can only change what it shows itself. */
  function writeLayout(layout) {
    home.layout = layout
    draw()
    if (!state.canEdit) {
      return
    }
    const { key } = state
    unsavedLayouts += 1
    lastLayout = lastLayout.then(async () => {
      const reply = await invoke('home.layout', {
        projectKey: key,
        operationId: crypto.randomUUID(),
        layout
      }).catch(() => null)
      unsavedLayouts -= 1
      if (!reply?.ok && key === state.key && state.home) {
        say("Couldn't save the layout. It goes back when you refresh.", true)
      }
    })
  }

  async function open(section, kind, id) {
    const name = `${kind}:${id}`
    if (opening.has(name)) {
      return
    }
    const { key } = state
    opening.add(name)
    const reply = await invoke('home.open', { projectKey: key, item: { kind, id } }).catch(
      () => null
    )
    opening.delete(name)
    if (key !== state.key || !home.isRead) {
      return
    }
    if (!reply?.ok) {
      say(reply ? refusalMessage(reply.code) : panel.unreachable, true)
    } else if (reply.value.opened) {
      say('')
    } else {
      say(ORIGIN_PROBLEMS[reply.value.state], true)
      ask(section)
    }
  }

  /** The pins around one on its shelf, and the pin that comes before those in the whole order. */
  function neighbors({ entry, shelf }) {
    const others = home.pins.filter((pin) => pin.entry.id !== entry.id)
    const place = home.pins.findIndex((pin) => pin.entry.id === entry.id)
    const before = home.pins.slice(0, place).findLast((pin) => pin.shelf === shelf)
    const after = home.pins.slice(place + 1).find((pin) => pin.shelf === shelf)
    return {
      first: !before,
      last: !after && !home.cursor,
      beforePrevious: before ? (others[others.indexOf(before) - 1]?.entry.id ?? null) : null,
      next: after?.entry.id ?? null
    }
  }

  /** Sends one change to the pins and shows what the owning host has after it. */
  async function changePins(command, input, done, conflict, focusOn) {
    const result = await change(command, { operationId: crypto.randomUUID(), ...input })
    if (!result || !(await read())) {
      return
    }
    checks.refresh()
    if (result.ok) {
      focus(...focusOn)
      say(done)
    } else {
      say(result.code === 'revision_conflict' ? conflict : refusalMessage(result.code), true)
    }
  }

  const place = ({ entry }, input, ...focusOn) =>
    changePins(
      'home.arrange',
      { id: entry.id, expectedRevision: home.revision, ...input },
      'Moved.',
      ORDER_CHANGED,
      focusOn.map((name) => `${name}:${entry.id}`)
    )

  /** The pin to pass can be on a page that isn't loaded yet. */
  async function moveDown(pin) {
    if (panel.isBusy()) {
      return
    }
    const { revision } = home
    while (!neighbors(pin).next && home.cursor) {
      if (!(await loadMore()) || home.revision !== revision) {
        return
      }
    }
    const { next } = neighbors(pin)
    if (next) {
      await place(pin, { after: next }, 'down', 'up')
    }
  }

  async function unpin({ entry }) {
    const { pins } = home
    const index = pins.findIndex((pin) => pin.entry.id === entry.id)
    const near = pins[index + 1] ?? pins[index - 1]
    await changePins(
      'resources.pin',
      { id: entry.id, expectedRevision: entry.revision, pinned: false },
      'Unpinned.',
      'This changed somewhere else. Check it and try again.',
      [near ? `unpin:${near.entry.id}` : 'arrange', 'arrange']
    )
  }

  const sectionView = {
    t,
    get canEdit() {
      return state.canEdit
    },
    at,
    open: (...item) => void open(...item)
  }
  const pinView = {
    t,
    language,
    shelves: Object.entries(SHELVES).map(([value, { title }]) => ({ value, name: t(title) })),
    get canEdit() {
      return state.canEdit
    },
    get arranging() {
      return home.arranging && state.canEdit
    },
    neighbors,
    copy: (text) => (copyText(text) ? say('Copied.') : say("Couldn't copy. Try again.", true)),
    details: ({ entry }) => panel.goTo(state.key, null, entry.id),
    moveUp: (pin) => void place(pin, { after: neighbors(pin).beforePrevious }, 'up', 'down'),
    moveDown: (pin) => void moveDown(pin),
    place: (pin, shelf) => void place(pin, { shelf }, 'shelf'),
    unpin: (pin) => void unpin(pin),
    liveNode: live.nodeOf,
    stateOf: checks.actions.stateOf,
    openSource: checks.actions.openSource
  }

  return {
    load,
    pause,
    draw,
    holdsDraft: () => note.holdsDraft() || presets.holdsDraft(),
    focus: () => (note.holdsDraft() ? note : presets).focus(),
    reset() {
      forget()
      home.arranging = false
      note.reset()
      presets.reset()
      draw()
    },
    capture: () => ({ note: note.capture(), preset: presets.capture() }),
    restore(view, key) {
      note.restore(view.note, key)
      presets.restore(view.preset, key)
    }
  }
}
