import { invoke } from '@quirky/plugin-sdk/panel'
import { createLivePins } from './live-pins.js'
import { button, element } from './panel-element.js'
import { controlIn, focusIfActive, redraw } from './panel-focus.js'
import { createPresetAgents } from './preset-agents.js'
import { createPresetEditing } from './preset-editing.js'
import { presetList } from './preset-list.js'
import { createPresetOpening, DELETED_ELSEWHERE } from './preset-opening.js'
import { refusalMessage } from './refusal-messages.js'

/**
 * The presets of one project: the list, the form for one, its preview or what became of it. Only one
 * of those is shown at a time, and a problem with them never hides the rest of the home.
 */
export function createWorkspacePresets(panel, { at, isLive }) {
  const { t, state, say, unreachable, change } = panel
  const status = element('p', { class: 'hint', role: 'status', 'data-preset-status': '' })
  const body = element('div', {})
  const node = element(
    'section',
    { id: 'presets', 'aria-label': t('Presets') },
    element('h2', {}, t('Presets')),
    status,
    body
  )
  const list = {
    /** `{items, places, unfinished}`, or null until it was read. */
    listed: null,
    isFailed: false,
    /** `{id, name, revision, unresolved, changed, operationId}` of the one that may be deleted. */
    deleting: null,
    places: () => list.listed?.places ?? [],
    read: readList
  }
  let turn = 0
  /** The form of an earlier view, until its project is shown. */
  let kept = null

  const agents = createPresetAgents(panel, () => draw())
  const parts = { body, agents, draw, closed }
  const live = createLivePins(panel, { at, isOn: isLive, scope: 'preset-' })
  const editing = createPresetEditing(panel, parts)
  const opening = createPresetOpening(panel, { ...parts, list, live })

  const ask = (command, input = {}) =>
    invoke(command, { projectKey: state.key, ...input }).catch(() => null)
  const sayProblem = (reply) =>
    say(
      reply?.code === 'not_found'
        ? DELETED_ELSEWHERE
        : reply
          ? refusalMessage(reply.code)
          : unreachable,
      true
    )

  /** The control of one preset, or the first thing here that still works. */
  const focusRow = (...names) =>
    focusIfActive(
      names.map((name) => controlIn(body, name)).find((control) => control) ??
        body.querySelector('button:not([disabled])')
    )

  function contents() {
    if (editing.isOpen()) {
      return editing.drawn()
    }
    if (opening.isOpen()) {
      return opening.drawn()
    }
    return [
      ...(state.canEdit && list.listed
        ? [
            element(
              'div',
              { class: 'actions' },
              button(t('New preset'), 'preset-new', () => {
                list.deleting = null
                editing.create()
              })
            )
          ]
        : []),
      ...presetList(list, listView)
    ]
  }

  function draw() {
    const held = body.contains(document.activeElement)
    const progress = editing.isOpen() ? '' : opening.progress()
    // Set only when it changes, because a screen reader says it again each time.
    if (status.textContent !== progress) {
      status.textContent = progress
    }
    redraw(body, contents())
    if (held && !body.contains(document.activeElement)) {
      focusRow()
    }
  }

  /** Stays here when it fails, because the rest of the home doesn't need it. */
  async function readList() {
    const asked = ++turn
    const reply = await ask('presets.list')
    if (turn === asked) {
      Object.assign(list, { listed: reply?.ok ? reply.value : null, isFailed: !reply?.ok })
      draw()
    }
  }

  /** Goes back to the list and to the preset that was open. */
  async function closed(id) {
    const focused = () =>
      body.contains(document.activeElement) ? document.activeElement.dataset.control : null
    draw()
    focusRow(`preset-open:${id}`, 'preset-new')
    const before = focused()
    await readList()
    // Someone may have gone on to something else while it was read.
    if (before && focused() === before) {
      focusRow(`preset-open:${id}`, 'preset-new')
    }
  }

  async function readPreset({ id }) {
    const { key } = state
    const reply = await ask('presets.read', { id })
    if (key !== state.key || editing.isOpen() || opening.isOpen()) {
      return null
    }
    if (reply?.ok) {
      return reply.value
    }
    if (reply?.code === 'not_found') {
      await readList()
    }
    sayProblem(reply)
    return null
  }

  async function edit(preset) {
    const found = await readPreset(preset)
    if (found) {
      list.deleting = null
      editing.edit(found)
    }
  }

  async function askDelete(preset, changed = false) {
    const found = await readPreset(preset)
    if (found) {
      const { id, name, revision } = found.preset
      list.deleting = {
        id,
        name,
        revision,
        unresolved: found.unresolved,
        changed,
        operationId: crypto.randomUUID()
      }
      say('')
      draw()
      focusRow('preset-question')
    }
  }

  async function remove() {
    const asked = list.deleting
    const { id, revision, operationId } = asked
    const result = await change('presets.delete', { operationId, id, expectedRevision: revision })
    if (!result || list.deleting !== asked) {
      return
    }
    if (result.code === 'revision_conflict') {
      await askDelete(asked, true)
      return
    }
    const items = list.listed?.items ?? []
    const index = items.findIndex((one) => one.id === id)
    const near = items[index + 1] ?? items[index - 1]
    list.deleting = null
    await readList()
    focusRow(`preset-open:${near?.id}`, 'preset-new')
    if (result.ok) {
      say('Preset deleted.')
    } else {
      sayProblem(result)
    }
  }

  const listView = {
    t,
    agentName: agents.nameOf,
    get canEdit() {
      return state.canEdit
    },
    get deleting() {
      return list.deleting
    },
    open(preset) {
      list.deleting = null
      opening.begin(preset)
    },
    goOn(run) {
      list.deleting = null
      opening.continueRun(run)
    },
    edit: (preset) => void edit(preset),
    askDelete: (preset) => void askDelete(preset),
    confirm: () => void remove(),
    cancel() {
      const { id } = list.deleting
      list.deleting = null
      draw()
      focusRow(`preset-delete:${id}`)
    }
  }

  function forget() {
    turn += 1
    Object.assign(list, { listed: null, isFailed: false, deleting: null })
    opening.drop()
    editing.forget()
    agents.forget()
    draw()
  }

  function resume() {
    const { key, draft } = kept ?? {}
    kept = null
    if (draft && key === state.key && state.canEdit && !editing.isOpen()) {
      editing.restore(draft)
    }
  }

  return {
    node,
    /** Reads everything that is shown again. */
    async load() {
      resume()
      const { key } = state
      await readList()
      if (key === state.key && list.listed) {
        editing.refresh()
        opening.refresh()
      }
    },
    /** Drops the answers that are still on their way. */
    pause() {
      turn += 1
      opening.pause()
    },
    restartLive: () => live.restart(),
    /** Leaves nothing of what was read, but keeps what someone typed. */
    forget,
    reset() {
      editing.drop()
      forget()
    },
    holdsDraft: editing.holdsDraft,
    focus: editing.focus,
    capture: editing.capture,
    restore(draft, key) {
      kept = draft && typeof draft === 'object' ? { key, draft } : null
    }
  }
}
