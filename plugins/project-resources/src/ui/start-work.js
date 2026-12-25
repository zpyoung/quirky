import { invoke } from '@quirky/plugin-sdk/panel'
import { element } from './panel-element.js'
import { controlIn, focusIfActive, redraw } from './panel-focus.js'
import { refusalMessage } from './refusal-messages.js'
import { readRows } from './resource-pages.js'
import { CHANGED_ELSEWHERE, SHARED } from './row-editing.js'
import { agentsFor, chosenIn, missingIn, startForm, TARGETS } from './start-draft.js'
import { isWatched, startHistory, statusOf } from './start-history.js'
import { startPreview } from './start-preview.js'
import { openStarted } from './started-work.js'

/** Seconds before each of the first looks at an open start. Later ones are a minute apart. */
const FIRST_WAITS = [5, 5, 10, 20, 20]
/** Ten minutes of them, unless New loop can still start it. */
const MAX_LOOKS = 14
const DRAFT_GONE = 'This draft was replaced or deleted.'
/** These end what was reviewed, so it can only be previewed again. */
const ENDED = ['start_changed', 'start_expired', 'not_found']

/** A preset asks for a new preview after these, and a start for it can't be planned again. */
const PRESET_ENDED = [
  'preset_changed',
  'preset_blocked',
  'start_unresolved',
  'workspace_not_opened'
]

const emptyDraft = () => ({
  /**
   * `{runId, stepId, name, peopleOnly}` of the preset that this agent is for. Everything but the
   * goal and the resources was chosen there.
   */
  preset: null,
  target: null,
  goal: '',
  workspaceId: null,
  agent: null,
  /** Each chosen resource, and whether its saved text goes with it. */
  chosen: new Map()
})

/** What someone reviewed, as choices they can change. `known` says more about its preset. */
const draftOf = ({ preset, preview: { target, goal, workspace, agent, resources } }, known) => ({
  preset: preset && {
    name: null,
    peopleOnly: [],
    ...(known?.stepId === preset.stepId ? known : {}),
    ...preset
  },
  target,
  goal,
  workspaceId: workspace?.id ?? null,
  agent,
  chosen: new Map(resources.map(({ id, includedText }) => [id, includedText !== null]))
})

/** Chooses, previews and starts work from resources. It takes the place of the list while open. */
export function createStartWork(panel, main, root) {
  const { t, language, state, say, unreachable } = panel
  const opener = main.querySelector('#start-work')
  const form = element('section', { 'aria-label': t('Start work') })
  const review = element('section', { 'aria-label': t('Preview') })
  const history = element('section', { 'aria-label': t('Started work') })
  const time = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
  /**
   * `{key, collection, back, draft, options, choices, choicesProblem, cursor, isAsking, isPlanning,
   * preview, plannedId, isSending, starts, startsCursor}`. Options, choices and starts are null until
   * they are read.
   */
  let open = null
  /** `{key, draft}` of an earlier view, until its project is shown. */
  let kept = null
  /** Counts the questions of each kind, so a slow answer never replaces a newer one. */
  const turns = { options: 0, choices: 0, starts: 0 }
  /** The timer of each start that its owner may still answer about. */
  const watched = new Map()
  root.append(form, review, history)

  const ask = (command, input) =>
    invoke(command, { projectKey: open.key, ...input }).catch(() => null)
  const sayProblem = (reply) => say(reply ? refusalMessage(reply.code) : unreachable, true)
  const sayStartProblem = (reply) =>
    reply?.code === 'not_found' ? say(DRAFT_GONE, true) : sayProblem(reply)

  function drawForm() {
    form.hidden = !open || !state.canEdit || Boolean(open.preview)
    redraw(
      form,
      form.hidden
        ? []
        : [element('h2', { tabindex: '-1' }, t('Start work')), startForm(open, formActions)]
    )
  }

  function drawPreview() {
    review.hidden = !open?.preview
    redraw(
      review,
      review.hidden
        ? []
        : startPreview(open.preview, {
            t,
            isSending: open.isSending,
            project: panel.scopes().find(({ key }) => key === open.key)?.text ?? open.key,
            agentName,
            confirm: () => void confirm(open.preview),
            edit: editPreview,
            cancel: () => void cancel(open.preview)
          })
    )
  }

  function drawHistory() {
    history.hidden = !open || Boolean(open.preview)
    redraw(
      history,
      history.hidden
        ? []
        : startHistory(open, {
            t,
            canEdit: state.canEdit,
            at: (moment) => time.format(moment),
            more: () => void loadStarts({ append: true }),
            open: openStart,
            check: (start) => void check(start, { isAsked: true }),
            confirm: (start) => void confirm(start),
            preview: (start) => void showAgain(start),
            cancel: (start) => void cancel(start)
          })
    )
  }

  function draw() {
    root.hidden = !open
    main.classList.toggle('starting', Boolean(open))
    drawForm()
    drawPreview()
    drawHistory()
  }

  function agentName(id) {
    const { agents = [], coordinators = [] } = open.options ?? {}
    return [...agents, ...coordinators].find((agent) => agent.id === id)?.label ?? id
  }

  const openStart = ({ target, reference }) =>
    void openStarted(panel, open.key, {
      kind: target === 'workstream' ? 'workstream' : 'session',
      id: reference
    })

  /** Keeps what was chosen while it can still be used, and otherwise takes what is usual. */
  function settleDraft() {
    const { draft, options } = open
    if (draft.preset) {
      return
    }
    const { targets, workspaceId } = options
    draft.workspaceId = workspaceId
    draft.target ??= Object.keys(TARGETS).find((target) => targets[target] === null) ?? null
    const agents = agentsFor(options, draft.target)
    if (!agents.some(({ id }) => id === draft.agent)) {
      draft.agent = (agents.find(({ isDefault }) => isDefault) ?? agents[0])?.id ?? null
    }
  }

  async function loadOptions(workspaceId = open.draft.workspaceId) {
    const at = open
    const turn = ++turns.options
    at.isAsking = true
    drawForm()
    const reply = await ask('starts.options', workspaceId ? { workspaceId } : {})
    if (open !== at || turn !== turns.options) {
      return
    }
    if (reply?.code === 'unknown_workspace' && workspaceId && !at.draft.preset) {
      at.draft.workspaceId = null
      await loadOptions(null)
      return
    }
    at.isAsking = false
    if (reply?.ok) {
      at.options = reply.value
      settleDraft()
    } else {
      sayProblem(reply)
    }
    drawForm()
  }

  /** Those that were chosen are shown even when they are further down the list. */
  async function loadChoices({ append = false } = {}) {
    const at = open
    const turn = ++turns.choices
    const wanted = (at.choices?.length ?? 0) + (append ? 1 : 0)
    const read = (collectionId, input) => readRows(at.key, collectionId, input).catch(() => null)
    const page = await read(at.collection?.id ?? null, { wanted: Math.max(wanted, 1) })
    const listed = page?.ok ? page.value.rows : []
    const isListed = (id) => listed.some(({ entry }) => entry.id === id)
    const others = await Promise.all(
      [...at.draft.chosen.keys()].filter((id) => !isListed(id)).map((only) => read(null, { only }))
    )
    if (open !== at || turn !== turns.choices) {
      return
    }
    at.choicesProblem = page?.ok ? null : page ? refusalMessage(page.code) : unreachable
    if (at.choicesProblem) {
      say(at.choicesProblem, true)
      drawForm()
      return
    }
    at.choices = [...others.flatMap((found) => (found?.ok ? found.value.rows : [])), ...listed]
    at.cursor = page.value.cursor
    drawForm()
  }

  async function loadStarts({ append = false } = {}) {
    const at = open
    const turn = ++turns.starts
    const reply = await ask('starts.list', append ? { cursor: at.startsCursor } : {})
    if (open !== at || turn !== turns.starts) {
      return
    }
    if (append && reply?.code === 'invalid_cursor') {
      await loadStarts()
      return
    }
    if (!reply?.ok) {
      // A lost grant looks like a lost connection, so nothing read earlier stays on screen.
      Object.assign(at, { starts: [], startsCursor: null })
      drawHistory()
      sayProblem(reply)
      return
    }
    const { items, nextCursor } = reply.value
    const shown = append ? at.starts : []
    const added = items.filter(({ id }) => !shown.some((start) => start.id === id))
    Object.assign(at, { starts: [...shown, ...added], startsCursor: nextCursor })
    drawHistory()
    if (state.canEdit) {
      added.filter(isWatched).forEach((start) => void check(start))
    }
  }

  /** Shows what the owning host says about one start, unless something newer is shown already. */
  function take(start) {
    const { starts } = open
    const before = starts?.find(({ id }) => id === start.id)
    if (before && before.updatedAt > start.updatedAt) {
      return
    }
    open.starts = before
      ? starts.map((one) => (one === before ? start : one))
      : [start, ...(starts ?? [])]
    drawHistory()
  }

  function unwatch() {
    watched.forEach(clearTimeout)
    watched.clear()
  }

  function watch(start, step = 0) {
    clearTimeout(watched.get(start.id))
    watched.delete(start.id)
    const isWaiting = start.state === 'opened' && Date.now() < start.expiresAt
    if (isWatched(start) && (step < MAX_LOOKS || isWaiting)) {
      const wait = FIRST_WAITS[step] ?? 60
      watched.set(
        start.id,
        setTimeout(() => void check(start, { step: step + 1 }), wait * 1000)
      )
    }
  }

  /** Only asks what became of it. Nothing is ever sent again by itself. */
  async function check(start, { step = 0, isAsked = false } = {}) {
    const at = open
    const reply = await ask('starts.check', { id: start.id })
    if (open !== at) {
      return
    }
    if (reply?.ok) {
      const before = at.starts?.find(({ id }) => id === start.id) ?? start
      const text = statusOf(reply.value, t)
      take(reply.value)
      if (isAsked || text !== statusOf(before, t)) {
        say(text)
      }
    } else if (reply?.code === 'not_found') {
      await loadStarts()
      sayStartProblem(reply)
      return
    } else if (isAsked) {
      sayProblem(reply)
    }
    watch(reply?.ok ? reply.value : start, step)
  }

  /** The buttons look the same while one works, so a second press only waits for the first. */
  async function plan() {
    const at = open
    if (at.isPlanning || at.isAsking || !at.options || !at.choices) {
      return
    }
    const missing = missingIn(at, t)
    if (missing) {
      const [, name, message] = missing
      say(message, true)
      form.querySelector(`[data-control^="${name}"]:not([disabled])`)?.focus()
      return
    }
    at.isPlanning = true
    say('Loading…')
    const { preset, target, goal, workspaceId, agent, chosen } = at.draft
    const reply = await ask('starts.plan', {
      ...(preset ? { preset: { runId: preset.runId, stepId: preset.stepId } } : {}),
      target,
      goal,
      ...(target === 'workstream' ? {} : { workspaceId }),
      ...(target === 'task' || target === 'workstream' ? { agent } : {}),
      resources: chosenIn(at, t).map(({ entry: { id } }) => ({
        id,
        includeText: chosen.get(id)
      }))
    })
    if (open !== at) {
      return
    }
    at.isPlanning = false
    if (preset && PRESET_ENDED.includes(reply?.code)) {
      await leave()
      sayProblem(reply)
      return
    }
    if (!reply?.ok) {
      sayProblem(reply)
      if (reply) {
        void loadOptions()
        void loadChoices()
      }
      return
    }
    // A new draft takes the place of the older ones.
    at.starts = at.starts?.filter(({ state: known }) => known !== 'draft') ?? null
    at.plannedId = reply.value.id
    take(reply.value)
    showPreview(reply.value)
  }

  function showPreview(start) {
    open.preview = start
    say('')
    draw()
    focusIfActive(review.querySelector('h2'))
  }

  /** Goes back to the choices, and to what is known about each start. */
  function leavePreview() {
    open.preview = null
    open.isSending = false
    draw()
  }

  /** What was typed since for something else stays. */
  function finishPreview() {
    if (open.preview.id === open.plannedId) {
      open.draft = emptyDraft()
      if (open.options) {
        settleDraft()
      }
    }
    leavePreview()
  }

  function editPreview() {
    open.draft = draftOf(open.preview, open.draft.preset)
    leavePreview()
    focusIfActive(form.querySelector('h2'))
    void loadOptions()
    void loadChoices()
  }

  /** A saved draft or one that wasn't started is reviewed again before it can be sent. */
  async function showAgain(start) {
    const at = open
    const reply = start.preview
      ? { ok: true, value: start }
      : await ask('starts.check', { id: start.id })
    if (open !== at || at.preview) {
      return
    }
    if (!reply?.ok) {
      sayStartProblem(reply)
      return
    }
    take(reply.value)
    if (reply.value.canSend && reply.value.preview) {
      showPreview(reply.value)
    } else {
      say(statusOf(reply.value, t))
    }
  }

  const focusStart = (id) => focusIfActive(history.querySelector(`[data-start="${id}"]`))

  /** Sends exactly what was reviewed. The worker joins a second request to the first one. */
  async function confirm(start) {
    const at = open
    if (at.isSending) {
      return
    }
    at.isSending = true
    if (at.preview) {
      drawPreview()
    }
    say('Asked to start. Waiting for an answer.')
    const reply = await ask('starts.confirm', { id: start.id, digest: start.digest })
    if (open !== at) {
      return
    }
    at.isSending = false
    if (reply && !reply.ok) {
      await refuse(start, reply)
      return
    }
    // Without an answer it may have started, so it is only looked up from here on.
    const now = reply?.value ?? { ...start, state: 'sending', canSend: false }
    if (at.preview && now.state === 'refused') {
      leavePreview()
    } else if (at.preview) {
      finishPreview()
    }
    take(now)
    say(statusOf(now, t), now.state === 'refused')
    watch(now)
    // New loop is open in front of this panel now and has the keyboard.
    if (now.state !== 'opened') {
      focusStart(now.id)
    }
  }

  async function refuse(start, reply) {
    if (start.preset && PRESET_ENDED.includes(reply.code)) {
      await leave()
    } else if (!open.preview) {
      await loadStarts()
    } else if (ENDED.includes(reply.code)) {
      take({ ...start, state: 'canceled', canSend: false })
      editPreview()
    } else {
      drawPreview()
    }
    sayStartProblem(reply)
  }

  async function cancel(start) {
    const at = open
    if (at.isSending) {
      return
    }
    const reply = await ask('starts.cancel', { id: start.id })
    if (open !== at) {
      return
    }
    if (!reply?.ok) {
      sayStartProblem(reply)
      return
    }
    if (at.preview) {
      finishPreview()
    }
    take(reply.value)
    watch(reply.value)
    say(statusOf(reply.value, t))
    focusStart(start.id)
  }

  /** Lets agents use one resource without leaving the choices. */
  async function share(entry) {
    const at = open
    const result = await panel.change('resources.share', {
      operationId: crypto.randomUUID(),
      id: entry.id,
      expectedRevision: entry.revision,
      visibility: 'agents'
    })
    if (!result || open !== at) {
      return
    }
    if (!result.ok) {
      say(
        result.code === 'revision_conflict' ? CHANGED_ELSEWHERE : refusalMessage(result.code),
        true
      )
      await loadChoices()
      return
    }
    at.choices = at.choices.map((choice) =>
      choice.entry.id === entry.id ? { ...choice, entry: result.value.entry } : choice
    )
    drawForm()
    focusIfActive(controlIn(form, `use-${entry.id}`))
    say(SHARED)
  }

  const formActions = {
    t,
    choose(id, isChosen) {
      const { chosen } = open.draft
      if (isChosen) {
        chosen.set(id, false)
      } else {
        chosen.delete(id)
      }
      drawForm()
    },
    include: (id, isIncluded) => open.draft.chosen.set(id, isIncluded),
    share: (entry) => void share(entry),
    more: () => void loadChoices({ append: true }),
    setGoal(goal) {
      open.draft.goal = goal
    },
    change(choice) {
      Object.assign(open.draft, choice)
      if (choice.workspaceId) {
        void loadOptions()
        return
      }
      if (open.options) {
        settleDraft()
      }
      drawForm()
    },
    preview: () => void plan(),
    cancel: () => void leave()
  }

  function load() {
    if (state.canEdit) {
      void loadOptions()
      void loadChoices()
    }
    void loadStarts()
  }

  /** `back` returns the keyboard to where this was opened from, when that isn't the header. */
  function begin(draft = null, back = null) {
    const { key, collection, workspace } = state
    open = {
      key,
      collection,
      back,
      draft: draft ?? {
        ...emptyDraft(),
        workspaceId: workspace?.key === key ? workspace.id : null
      },
      options: null,
      choices: null,
      choicesProblem: null,
      cursor: null,
      isAsking: false,
      isPlanning: false,
      preview: null,
      plannedId: null,
      isSending: false,
      starts: null,
      startsCursor: null
    }
    say('')
    draw()
    panel.redraw()
    load()
  }

  function close() {
    if (open) {
      unwatch()
      open = null
      draw()
    }
  }

  /** The rows name what was started from them, so they are read again. */
  function leave() {
    const back = open.back ?? (() => opener.focus())
    close()
    panel.redraw()
    back()
    return panel.read()
  }

  const editor = {
    problem: 'Start or cancel the work you are preparing first.',
    isOpen: () => open !== null,
    close,
    toggle() {
      panel.leaveDrafts(() => {
        if (open) {
          void leave()
        } else {
          begin()
          ;(state.canEdit ? form : history).querySelector('h2').focus()
        }
      })
    },
    /** Reviews one agent of a preset, with what the preset says about it filled in. */
    beginFor(preset, { resources, ...choices }, back) {
      panel.leaveDrafts(() => {
        const draft = { ...emptyDraft(), ...choices, preset }
        begin({ ...draft, chosen: new Map(resources.map((id) => [id, false])) }, back)
        form.querySelector('h2').focus()
      })
    },
    /** Shows a start that never happened, so it can be reviewed and sent again. */
    review(start, back) {
      panel.leaveDrafts(() => {
        begin(null, back)
        history.querySelector('h2').focus()
        void showAgain(start)
      })
    },
    holdsDraft: () =>
      Boolean(
        open?.preview ||
        (open && (open.draft.goal.trim() || (!open.draft.preset && open.draft.chosen.size > 0)))
      ),
    focus: () => controlIn(open.preview ? review : form, 'cancel')?.focus(),
    reset: close,
    /** Asks again after the projects or the records may have changed. */
    refresh() {
      if (open) {
        draw()
        load()
      }
    },
    /** Someone may have pressed Start loop or closed an agent while this wasn't seen. */
    lookAgain: () => open?.starts?.filter(isWatched).forEach((start) => void check(start)),
    /** Drops the answer that is still on its way. */
    pause() {
      turns.starts += 1
    },
    capture() {
      if (!open) {
        return null
      }
      const { chosen, ...draft } = open.draft
      return { ...draft, chosen: [...chosen] }
    },
    restore(view, key) {
      if (typeof view?.goal === 'string' && Array.isArray(view.chosen)) {
        const { preset, target, goal, workspaceId, agent, chosen } = view
        const isKnown = Object.hasOwn(TARGETS, target ?? '')
        kept = {
          key,
          draft: {
            preset: Array.isArray(preset?.peopleOnly) ? preset : null,
            target: isKnown ? target : null,
            goal,
            workspaceId,
            agent,
            chosen: new Map(chosen.filter(Array.isArray))
          }
        }
      }
    },
    /** Opens an earlier view again, once its project is shown. */
    resume() {
      const { key, draft } = kept ?? {}
      kept = null
      if (draft && key === state.key && !open) {
        begin(draft)
      }
    }
  }
  return editor
}
