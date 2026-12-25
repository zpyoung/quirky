import { invoke } from '@quirky/plugin-sdk/panel'
import { controlIn, focusIfActive, rowIn } from './panel-focus.js'
import { presetPreview } from './preset-preview.js'
import { presetResults, progressText } from './preset-results.js'
import { refusalMessage } from './refusal-messages.js'
import { statusOf } from './start-history.js'
import { openStarted } from './started-work.js'

export const DELETED_ELSEWHERE = 'This preset was deleted somewhere else.'
/** What was reviewed doesn't stand any more, so it is previewed again before anything opens. */
const ENDED = ['preset_changed', 'preset_blocked', 'workspace_not_opened', 'operation_reused']
const PROBLEMS = {
  not_found: DELETED_ELSEWHERE,
  start_unavailable: 'This preset is still being opened there. Try again in a moment.',
  start_unresolved: "It isn't known if this terminal started. Look in the workspace first."
}

const waitingIn = ({ steps }) => steps.filter(({ status }) => status === 'pending').length

/**
 * Previews a preset in one workspace, opens it and shows what became of it. `list` has the places
 * and reads them again, and `body` is what this is drawn into.
 */
export function createPresetOpening(panel, { body, list, agents, live, draw, closed }) {
  const { t, state, say, unreachable } = panel
  /**
   * `{presetId, name, place, where, reply, isAsking, isOpening, isStale}`. `where` is what the list said
   * about the place when it was chosen.
   */
  let preview = null
  /**
   * `{value, isWorking, turn, asked, starts}`. `value` is null until the run was read, and `turn`
   * changes with each command, so a slow read never replaces what one answered.
   */
  let run = null
  let turn = 0

  const ask = (command, input) =>
    invoke(command, { projectKey: state.key, ...input }).catch(() => null)
  const sayProblem = (reply) =>
    say(reply ? (PROBLEMS[reply.code] ?? refusalMessage(reply.code)) : unreachable, true)
  const placeNamed = (place) => list.places().find((one) => one.place === place)
  const focusHeading = () => focusIfActive(body.querySelector('h3'))

  /** The workspace that this panel was opened from, when it belongs to the project. */
  function usualPlace() {
    const { workspace, key } = state
    const own = workspace?.key === key ? placeNamed(workspace.id) : null
    return (own ?? list.places()[0])?.place ?? null
  }

  function drop() {
    preview = null
    run = null
    turn += 1
    live.keep([])
  }

  function close(message = null) {
    const id = preview?.presetId ?? run?.presetId
    drop()
    closed(id)
    if (message) {
      say(message, true)
    }
  }

  /** Asks what opening it would do now. Nothing that was read for another place stays shown. */
  async function look() {
    const at = preview
    const asked = ++turn
    if (!at.place) {
      draw()
      return
    }
    at.isAsking = true
    draw()
    let reply = await ask('presets.preview', { presetId: at.presetId, place: at.place })
    if (turn === asked && reply?.code === 'unknown_workspace') {
      // A paired device gets new handles from a new worker, for the same places.
      await list.read()
      if (turn !== asked) {
        return
      }
      const same = list
        .places()
        .find(({ kind, name }) => kind === at.where?.kind && name === at.where.name)
      choosePlace(at, same?.place ?? usualPlace())
      reply = at.place
        ? await ask('presets.preview', { presetId: at.presetId, place: at.place })
        : reply
    }
    if (turn !== asked) {
      return
    }
    at.isAsking = false
    if (reply?.code === 'not_found') {
      close(DELETED_ELSEWHERE)
      return
    }
    Object.assign(at, { reply: reply?.ok ? reply.value : null, isStale: false })
    if (reply?.ok) {
      at.name = reply.value.name
      agents.learn(reply.value.steps)
    } else {
      sayProblem(reply)
    }
    draw()
  }

  const choosePlace = (at, place) => Object.assign(at, { place, where: placeNamed(place) })

  function begin({ id, name = null }, place = null) {
    drop()
    preview = {
      presetId: id,
      name,
      reply: null,
      isAsking: false,
      isOpening: false,
      isStale: false
    }
    choosePlace(preview, place ?? usualPlace())
    void look()
  }

  /** Opens exactly what is shown. The worker joins a second press to the first one. */
  async function open() {
    const at = preview
    if (at.isAsking || at.isOpening) {
      return
    }
    at.isOpening = true
    say('')
    draw()
    const { presetId, place } = at
    const { runId, revision, digest } = at.reply
    let reply = await ask('presets.open', { runId, presetId, revision, place, digest })
    if (preview !== at) {
      return
    }
    if (!reply) {
      // It may be open all the same, and then its run was saved.
      const saved = await ask('presets.run', { runId })
      reply = saved?.ok ? saved : null
      if (preview !== at) {
        return
      }
    }
    at.isOpening = false
    if (reply?.ok) {
      showRun(reply.value)
      return
    }
    at.isStale = ENDED.includes(reply?.code)
    sayProblem(reply)
    draw()
  }

  function showRun(value) {
    drop()
    run = {
      presetId: value.presetId,
      value,
      isWorking: false,
      turn: 0,
      asked: null,
      starts: new Map()
    }
    draw()
    focusHeading()
    void goOn()
  }

  function takeRun(value) {
    run.value = value
    if (value.steps.some(({ step }) => step.kind === 'agent' && !agents.isKnown(step.agent))) {
      void agents.load()
    }
    draw()
  }

  /** Shows what the owning host has saved about the run, and changes nothing. */
  async function readRun(runId = run.value.runId) {
    const at = run
    const read = at.turn
    const reply = await ask('presets.run', { runId })
    if (run !== at || at.turn !== read) {
      return
    }
    if (reply?.ok) {
      takeRun(reply.value)
    } else {
      // A lost grant looks like a lost connection, so nothing read earlier stays on screen.
      close(reply?.code === 'preset_changed' ? DELETED_ELSEWHERE : null)
      if (reply?.code !== 'preset_changed') {
        sayProblem(reply)
      }
    }
  }

  /** Runs one command on the run at a time. Returns false when it was refused or not answered. */
  async function work(command, input = {}) {
    const at = run
    if (at.isWorking) {
      return false
    }
    at.isWorking = true
    at.turn += 1
    say('')
    draw()
    const reply = await ask(command, { runId: at.value.runId, ...input })
    if (run !== at) {
      return false
    }
    at.isWorking = false
    at.turn += 1
    if (reply?.ok) {
      takeRun(reply.value)
      return true
    }
    // Whatever it did before that was saved with the run.
    await readRun()
    if (run === at) {
      sayProblem(reply)
    }
    return false
  }

  /** Goes on with one press while entries are waiting. Nothing else starts this by itself. */
  async function goOn({ isAsked = false } = {}) {
    const at = run
    let isDue = isAsked
    while (run === at && at.value.isCurrent && (isDue || !at.value.isComplete)) {
      const before = waitingIn(at.value)
      if (!(await work('presets.resume')) || (!isDue && waitingIn(at.value) >= before)) {
        return
      }
      isDue = false
    }
  }

  async function continueRun({ runId, presetId }) {
    drop()
    run = { presetId, value: null, isWorking: false, turn: 0, asked: null, starts: new Map() }
    const at = run
    draw()
    await readRun(runId)
    if (run === at) {
      focusHeading()
      await goOn({ isAsked: true })
    }
  }

  function askTerminal({ id }, isAsked) {
    if (run.isWorking) {
      return
    }
    run.asked = isAsked ? id : null
    draw()
    controlIn(body, isAsked ? 'preset-question' : `preset-terminal:${id}`)?.focus()
  }

  /** The host starts it only as the question said, and once. */
  async function startTerminal({ id, title }) {
    if (run.isWorking) {
      return
    }
    run.asked = null
    const reviewed = { workspaceId: run.value.workspaceId, title }
    draw()
    rowIn(body, id)?.focus()
    await work('presets.startTerminal', { stepId: id, reviewed })
  }

  /** The keyboard goes back to the entry after the start was reviewed. */
  const backTo = (id) => () =>
    focusIfActive(controlIn(body, `preset-review:${id}`) ?? rowIn(body, id))

  function reviewStart({ step }) {
    if (run.isWorking) {
      return
    }
    const { runId, name, workspaceId, steps } = run.value
    const entries = steps.flatMap(({ entry }) => entry ?? [])
    const isShared = ({ visibility }) => visibility === 'agents'
    const idsOf = (some) => some.map(({ id }) => id)
    panel.startWork.beginFor(
      {
        runId,
        stepId: step.id,
        name,
        peopleOnly: idsOf(entries.filter((entry) => !isShared(entry)))
      },
      {
        target: step.target,
        agent: step.agent,
        workspaceId,
        resources: idsOf(entries.filter(isShared))
      },
      backTo(step.id)
    )
  }

  /** Only asks its owner. Whether it can be sent again is known from that answer alone. */
  async function askAbout(command, start) {
    const at = run
    const reply = await ask(command, { id: start.id })
    if (run !== at) {
      return
    }
    if (reply?.ok) {
      at.starts.set(start.id, reply.value)
      await readRun()
      if (run === at) {
        say(statusOf(reply.value, t))
      }
    } else {
      sayProblem(reply)
    }
  }

  const sendAgain = (start) => panel.startWork.review(start, backTo(start.preset?.stepId))
  const starts = {
    open: ({ reference }) => void openStarted(panel, state.key, { kind: 'session', id: reference }),
    check: (start) => void askAbout('starts.check', start),
    cancel: (start) => void askAbout('starts.cancel', start),
    preview: sendAgain,
    confirm: sendAgain
  }

  /** What a check just said, unless the run knows something newer. */
  function withChecked(value) {
    const steps = value.steps.map((row) => {
      const checked = run.starts.get(row.start?.id)
      return checked && checked.updatedAt >= row.start.updatedAt ? { ...row, start: checked } : row
    })
    return { ...value, steps }
  }

  function drawn() {
    const placeName = (key) => placeNamed(key)?.name ?? null
    const words = { t, agentName: agents.nameOf, placeName }
    if (preview) {
      return presetPreview(preview, list.places(), {
        ...words,
        canEdit: state.canEdit,
        workspace: placeName(preview.place) ?? '',
        change(place) {
          Object.assign(choosePlace(preview, place), { reply: null, isStale: false })
          say('')
          void look()
        },
        look: () => {
          if (!preview.isAsking) {
            say('')
            void look()
          }
        },
        open: () => void open(),
        cancel: () => {
          if (!preview.isOpening) {
            close()
          }
        }
      })
    }
    if (!run.value) {
      return []
    }
    const value = withChecked(run.value)
    live.keep(
      value.steps.flatMap(({ status, entry }) => (status === 'shown' && entry ? [{ entry }] : []))
    )
    return presetResults(value, {
      ...words,
      workspace: value.workspaceName,
      isWorking: run.isWorking,
      asked: run.asked,
      liveNode: live.nodeOf,
      starts,
      tryAgain: ({ id }) => void work('presets.resume', { stepId: id }),
      choose: ({ id }, choice) => void work('presets.resume', { stepId: id, choice }),
      askTerminal: (step) => askTerminal(step, true),
      keepClosed: (step) => askTerminal(step, false),
      startTerminal: (step) => void startTerminal(step),
      reviewStart,
      goOn: () => void goOn({ isAsked: true }),
      previewAgain: () => {
        if (!run.isWorking) {
          begin({ id: value.presetId, name: value.name }, value.workspaceId)
          focusHeading()
        }
      },
      close: () => close()
    })
  }

  /** One short line for a screen reader, which hears it whenever it changes. */
  function progress() {
    if (preview) {
      return preview.isOpening ? t('Opening…') : preview.isAsking ? t('Checking…') : ''
    }
    if (!run?.value) {
      return run ? t('Loading…') : ''
    }
    return run.isWorking ? t('Opening…') : progressText(run.value, t)
  }

  return {
    isOpen: () => Boolean(preview || run),
    drawn,
    progress,
    begin(preset, place) {
      say('')
      begin(preset, place)
      focusHeading()
    },
    continueRun: (unfinished) => {
      say('')
      void continueRun(unfinished)
    },
    drop,
    /** Drops the answer that is still on its way. */
    pause() {
      if (preview) {
        turn += 1
      }
    },
    refresh() {
      if (preview && !preview.isOpening) {
        void look()
      } else if (run?.value && !run.isWorking) {
        void readRun()
      }
    }
  }
}
