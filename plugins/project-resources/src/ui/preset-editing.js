import { invoke } from '@quirky/plugin-sdk/panel'
import { controlIn } from './panel-focus.js'
import { MAX_ENTRIES, presetEditor } from './preset-editor.js'
import { refusalMessage } from './refusal-messages.js'
import { readRows } from './resource-pages.js'

/** The only agent that has a mode for looking without changing anything. */
const INVESTIGATOR = 'claude'
const RESOURCE_GONE =
  'One of these resources was removed. Take it off the list, then save the preset again.'
const REFUSALS = { limit_reached: 'A project or folder can have 50 presets.' }

/** Names one entry's tab, shell or agent for good, so it's never given to anything else. */
const newStepId = () => `step_${crypto.randomUUID()}`
const contentOf = ({ name, rows }) => JSON.stringify([name, rows.map(({ step }) => step)])

const isStep = (step) => typeof step?.id === 'string' && typeof step.kind === 'string'

/** Creates and changes presets. `closed` is called with the preset to go back to, or null. */
export function createPresetEditing(panel, { body, agents, draw, closed }) {
  const { t, state, say, change } = panel
  /**
   * `{id, revision, name, rows, entries, choices, notice, before, operationId}`. A row is
   * `{key, step}`, and its key stays when its step is replaced. An entry is null when its resource
   * is gone, and missing until it was read. `before` is what an untouched form holds.
   */
  let draft = null

  const isEdited = () => Boolean(draft && contentOf(draft) !== draft.before)
  const rowOf = (key) => draft.rows.find((row) => row.key === key)

  /** A changed form is another request. A retry of the same one keeps its operation ID. */
  function touch() {
    draft.operationId = crypto.randomUUID()
  }

  function begin({ id, revision, name, steps }, before = null) {
    draft = {
      id,
      revision,
      name,
      rows: steps.map((step) => ({ key: step.id, step })),
      entries: new Map(),
      choices: null,
      notice: null,
      before: null,
      operationId: crypto.randomUUID()
    }
    draft.before = before ?? contentOf(draft)
  }

  async function readEntries({ again = false } = {}) {
    const at = draft
    const wanted = at.rows
      .flatMap(({ step }) => (step.kind === 'resource' ? [step.resourceId] : []))
      .filter((id) => again || !at.entries.has(id))
    const found = await Promise.all(
      wanted.map((only) => readRows(state.key, null, { only }).catch(() => null))
    )
    if (draft !== at) {
      return
    }
    found.forEach((page, index) => {
      if (page?.ok || page?.code === 'not_found') {
        at.entries.set(wanted[index], page.value?.rows[0]?.entry ?? null)
      }
    })
    draw()
  }

  function create() {
    begin({ id: null, revision: null, name: '', steps: [] })
    void agents.load()
    say('')
    draw()
    controlIn(body, 'preset-name').focus()
  }

  function edit({ preset, entries }) {
    begin({ ...preset, steps: preset.definition.steps })
    void agents.load()
    for (const step of preset.definition.steps.filter(({ kind }) => kind === 'resource')) {
      draft.entries.set(step.resourceId, entries.find(({ id }) => id === step.resourceId) ?? null)
    }
    say('')
    draw()
    controlIn(body, 'preset-name').focus()
  }

  function close() {
    if (!panel.isBusy()) {
      const { id } = draft
      draft = null
      say('')
      closed(id)
    }
  }

  async function loadChoices(wanted) {
    const at = draft
    const { choices } = at
    const page = await readRows(state.key, null, { wanted }).catch(() => null)
    if (draft !== at || at.choices !== choices) {
      return
    }
    if (page?.ok) {
      Object.assign(choices, { rows: page.value.rows, cursor: page.value.cursor, isFailed: false })
    } else {
      choices.isFailed = true
      say(page ? refusalMessage(page.code) : panel.unreachable, true)
    }
    draw()
  }

  function add(step) {
    draft.rows.push({ key: step.id, step })
    touch()
    draw()
  }

  function includeResource(entry, isUsed) {
    if (isUsed) {
      draft.entries.set(entry.id, entry)
      add({
        kind: 'resource',
        id: newStepId(),
        required: false,
        resourceId: entry.id,
        bindingRevision: entry.binding.revision
      })
    } else {
      draft.rows = draft.rows.filter(({ step }) => step.resourceId !== entry.id)
      touch()
      draw()
    }
  }

  function addTerminal() {
    const id = newStepId()
    add({ kind: 'terminal', id, required: false, profile: 'default', title: t('Terminal') })
    const title = controlIn(body, `preset-title:${id}`)
    title.focus()
    title.select()
  }

  function addAgent() {
    const offered = agents.options()?.agents ?? []
    const agent = offered.find(({ isDefault }) => isDefault) ?? offered[0]
    if (agent) {
      const id = newStepId()
      add({ kind: 'agent', id, required: false, agent: agent.id, target: 'task' })
      controlIn(body, `preset-agent:${id}`).focus()
    }
  }

  function setAgent(key, next) {
    const row = rowOf(key)
    const { target = row.step.target } = next
    const agent = target === 'investigation' ? INVESTIGATOR : (next.agent ?? row.step.agent)
    row.step = { ...row.step, target, agent, id: newStepId() }
    touch()
    draw()
  }

  /** The keyboard stays with what was moved. */
  function move(key, by) {
    const { rows } = draft
    const from = rows.findIndex((row) => row.key === key)
    const to = from + by
    if (to < 0 || to >= rows.length) {
      return
    }
    rows.splice(to, 0, ...rows.splice(from, 1))
    touch()
    draw()
    const [first, second] = by < 0 ? ['up', 'down'] : ['down', 'up']
    const nodes = [first, second].map((name) => controlIn(body, `preset-${name}:${key}`))
    nodes.find(({ disabled }) => !disabled)?.focus()
    say('Moved.')
  }

  function remove(key) {
    const index = draft.rows.findIndex((row) => row.key === key)
    draft.rows.splice(index, 1)
    touch()
    draw()
    const near = draft.rows[index] ?? draft.rows[index - 1]
    controlIn(body, near ? `preset-remove:${near.key}` : 'preset-add-resource').focus()
    say('Removed.')
  }

  /** The first thing that is missing, and the control that it belongs to. */
  function missing() {
    const { name, rows } = draft
    const untitled = rows.find(({ step }) => step.kind === 'terminal' && !step.title.trim())
    return [
      [!name.trim(), 'preset-name', 'Enter a name for the preset.'],
      [rows.length === 0, 'preset-add-resource', 'Add at least one entry.'],
      [rows.length > MAX_ENTRIES, 'preset-name', 'A preset can have 20 entries.'],
      [Boolean(untitled), `preset-title:${untitled?.key}`, 'Give each terminal a title.']
    ].find(([fails]) => fails)
  }

  /** What a step points to now is what the person sees in this form. */
  function stepToSave(step) {
    if (step.kind === 'resource') {
      const entry = draft.entries.get(step.resourceId)
      return { ...step, bindingRevision: entry?.binding.revision ?? step.bindingRevision }
    }
    return step.kind === 'terminal' ? { ...step, title: step.title.trim() } : step
  }

  async function save() {
    const sent = draft
    const problem = missing()
    if (problem) {
      const [, name, message] = problem
      say(message, true)
      controlIn(body, name)?.focus()
      return
    }
    const { id, revision, operationId } = sent
    const result = await change('presets.save', {
      operationId,
      ...(id ? { id, expectedRevision: revision } : {}),
      name: sent.name.trim(),
      definition: { version: 1, steps: sent.rows.map(({ step }) => stepToSave(step)) }
    })
    if (!result || draft !== sent) {
      return
    }
    if (result.ok) {
      draft = null
      await closed(result.value.preset.id)
      say('Preset saved.')
      return
    }
    touch()
    sent.notice = null
    say('')
    if (result.code === 'revision_conflict') {
      sent.revision = result.current.revision
      sent.notice =
        'This preset changed somewhere else. Your changes are kept. Save again to replace it.'
    } else if (result.code === 'not_found') {
      await afterNotFound(sent)
    } else {
      say(REFUSALS[result.code] ?? refusalMessage(result.code), true)
    }
    if (draft === sent) {
      draw()
    }
  }

  /** Either the preset or one of its resources is gone, and the answer doesn't say which. */
  async function afterNotFound(sent) {
    const { id } = sent
    const reply = id
      ? await invoke('presets.read', { projectKey: state.key, id }).catch(() => null)
      : null
    if (draft !== sent) {
      return
    }
    if (reply?.code === 'not_found') {
      Object.assign(sent, { id: null, revision: null })
      sent.notice =
        'This preset was deleted somewhere else. Your changes are kept. Save again to make a new one.'
      return
    }
    sent.notice = RESOURCE_GONE
    await readEntries({ again: true })
  }

  const view = {
    t,
    agentName: agents.nameOf,
    get options() {
      return agents.options()
    },
    get isOptionsFailed() {
      return agents.isFailed()
    },
    setName(name) {
      draft.name = name
      touch()
    },
    setTitle(key, title) {
      const row = rowOf(key)
      row.step = { ...row.step, title }
      touch()
    },
    require(key, required) {
      const row = rowOf(key)
      row.step = { ...row.step, required }
      touch()
    },
    setAgent,
    move,
    remove,
    includeResource,
    more: () => void loadChoices((draft.choices.rows?.length ?? 0) + 1),
    chooseResources() {
      draft.choices = draft.choices ? null : { rows: null, cursor: null, isFailed: false }
      draw()
      if (draft.choices) {
        void loadChoices(1)
      }
    },
    addTerminal,
    addAgent,
    save: () => void save(),
    cancel: close,
    /** Escape never drops something that was typed. */
    leaveUnchanged() {
      if (!isEdited()) {
        close()
      }
    }
  }

  return {
    isOpen: () => draft !== null,
    drawn: () => presetEditor(draft, view),
    create,
    edit,
    holdsDraft: isEdited,
    focus: () => controlIn(body, 'preset-save')?.focus(),
    drop() {
      draft = null
    },
    /** Keeps what was typed, and lets go of what was read about it. */
    forget() {
      if (draft) {
        Object.assign(draft, { entries: new Map(), choices: null })
      }
    },
    /** Reads again what a lost connection left out. */
    refresh() {
      if (draft) {
        void agents.load()
        void readEntries()
      }
    },
    capture() {
      if (!isEdited()) {
        return null
      }
      const { id, revision, name, rows, before } = draft
      return { id, revision, name, before, steps: rows.map(({ step }) => step) }
    },
    restore({ id, revision, name, before, steps }) {
      const isKnown = typeof id === 'string' && Number.isInteger(revision)
      if (typeof name === 'string' && Array.isArray(steps) && steps.every(isStep)) {
        begin(
          { id: isKnown ? id : null, revision: isKnown ? revision : null, name, steps },
          typeof before === 'string' ? before : ''
        )
      }
    }
  }
}
