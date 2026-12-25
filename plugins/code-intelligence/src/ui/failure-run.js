import { faultText } from './check-wording.js'
import { createFailureView } from './failure-view.js'
import { noteRefusalText, refusalText } from './failure-wording.js'

/**
 * What the index says would happen if one step failed, and the checks that asks for. Nothing fails
 * for it. A check only becomes a review note when its button is pressed.
 */
export function createFailureRun(
  { form, root },
  { t, ask, askPlain, say, question, sources, back }
) {
  const select = form.querySelector('select')
  let turns = 0
  let request = null
  /** The failure on the screen, or null. */
  let shown = null
  /** The button that opened a source, which gets the keyboard back. */
  let opener = null

  const view = createFailureView(root, {
    t,
    show: (citation) => {
      opener = document.activeElement
      void sources.show(citation)
    },
    add: (check) => void addNote(check),
    close: leave
  })

  function clear() {
    turns += 1
    if (request) {
      void askPlain('explorer.cancel', { target: request })
      request = null
    }
    shown = null
    opener = null
    view.clear()
  }

  function leave() {
    clear()
    say('')
    back()
  }

  /** Null when the reply is no longer wanted. */
  async function askFor(command, asked, more = {}) {
    const turn = turns
    const id = crypto.randomUUID()
    request = id
    view.busy(true)
    const { start, target, fault, depth } = asked
    const answer = await ask(command, { requestId: id, start, target, fault, depth, ...more })
    if (turn !== turns) {
      return null
    }
    request = null
    view.busy(false)
    return answer ?? { status: 'unavailable' }
  }

  const failed = ({ status, flows, proposals }) =>
    status === 'stale' || status === 'unavailable' || (flows ?? proposals).length === 0

  async function show(asked, { focus }) {
    clear()
    say(t('Loading…'))
    const answer = await askFor('explorer.failure', asked)
    if (!answer) {
      return
    }
    if (failed(answer)) {
      say(refusalText(answer.reason, t), true)
      return
    }
    const steps = [...answer.steps]
    let { cursor } = answer
    while (cursor) {
      const next = await askFor('explorer.failure', asked, { cursor })
      if (!next) {
        return
      }
      if (failed(next)) {
        say(refusalText(next.reason, t), true)
        return
      }
      steps.push(...next.steps)
      cursor = next.cursor
    }
    shown = { asked, answer, steps, checks: null, notes: new Map(), problem: null }
    view.render(shown)
    view.showChecks(shown)
    if (focus) {
      root.querySelector('h2').focus()
    }
    say(
      t('Showing what happens if {failure}.', {
        failure: faultText(asked.fault, answer.flows[0].failed.name, t)
      })
    )
    await suggest(shown)
  }

  /** The failure is worth reading without its checks, so they follow and can be missing. */
  async function suggest(current) {
    const answer = await askFor('explorer.checks', current.asked)
    if (!answer) {
      return
    }
    if (failed(answer)) {
      current.problem = refusalText(answer.reason, t)
    } else {
      current.checks = answer
      current.notes = new Map(answer.notes.map(({ id, state }) => [id, state]))
    }
    view.showChecks(current)
  }

  async function addNote(check) {
    if (request) {
      return
    }
    const current = shown
    const answer = await askFor('explorer.note', current.asked, { checkId: check.id })
    if (!answer) {
      return
    }
    if (answer.status !== 'ok') {
      say(noteRefusalText(answer.reason, t), true)
      return
    }
    current.notes.set(check.id, 'open')
    view.showChecks(current)
    view.focusCheck(check.id)
    say(
      t(
        answer.note === 'added'
          ? 'Added to the review notes of this workspace. Choose there whether to send it.'
          : 'This check is already in the review notes of this workspace.'
      )
    )
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const asked = question()
    if (!asked) {
      say(t('Select a step, a handler or a place in the code first.'), true)
      return
    }
    void show({ ...asked, fault: select.value }, { focus: true })
  })
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (sources.shown()) {
      sources.close()
    } else {
      leave()
    }
  })

  return {
    clear,
    /** Whether an index is open to ask about. */
    offer(is) {
      form.hidden = !is
    },
    /** Goes back to where a source was opened from. False when that was somewhere else. */
    returnFocus() {
      const from = opener
      opener = null
      if (!from?.isConnected) {
        return false
      }
      from.focus()
      return true
    },
    /** The question to ask again after a reload. No answer is kept anywhere. */
    capture: () => shown?.asked ?? null,
    restore(asked) {
      if (![...select.options].some(({ value }) => value === asked.fault)) {
        return
      }
      select.value = asked.fault
      // A reload can happen while the user types somewhere else.
      void show(asked, { focus: false })
    }
  }
}
