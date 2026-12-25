import {
  endedText,
  isEnded,
  refusalText,
  runText,
  spanNames,
  stepWords
} from './observation-wording.js'
import { createObservedPathView } from './observed-path-view.js'
import { element } from './panel-element.js'

/** An agent can erase a run while its path is on the screen, and nothing tells the panel. */
const RECHECK_MS = 15_000

const placeOf = (site) => (site ? `${site.path}#${site.symbol ?? ''}` : null)

/**
 * What one recorded run shows of the path from one place. It is only asked for on request, and
 * dropped as a whole once the run, the index or the grant behind it is gone.
 */
export function createObservedRun(
  { form, root },
  { t, ask, askPlain, say, place, generation, changed, back }
) {
  const select = form.querySelector('select')
  const field = form.querySelector('input')
  let runs = []
  /** The run of a path that is asked for again before the runs are listed. */
  let preferred = ''
  let turns = 0
  let request = null
  /** The path on the screen, or null. */
  let shown = null
  let recheck = null
  /** Puts the keyboard back where the path was opened from, or says that it can't. */
  let returnFocus = null

  const view = createObservedPathView(root, {
    t,
    evidence,
    more: () => void loadSpans(),
    close: () => {
      const returned = returnFocus
      clear()
      if (!returned?.()) {
        back()
      }
    }
  })

  function clear() {
    turns += 1
    if (request) {
      void askPlain('explorer.cancel', { target: request })
      request = null
    }
    clearInterval(recheck)
    const had = shown !== null
    shown = null
    returnFocus = null
    view.clear()
    if (had) {
      changed()
    }
  }

  function refuse(reason, { generationId } = {}) {
    clear()
    say(
      generationId && reason === 'generation_unavailable'
        ? t('The index of this run was replaced.')
        : refusalText(reason, t),
      true
    )
    if (isEnded(reason)) {
      void list()
    }
  }

  /** Reads the runs again, and drops the path of one that may no longer be shown. */
  async function list() {
    const answer = await askPlain('explorer.runs')
    if (answer?.status !== 'ok') {
      return
    }
    // An unchanged list stays as it is, since someone can be choosing from it.
    if (JSON.stringify(runs) !== JSON.stringify(answer.runs)) {
      runs = answer.runs
      const chosen = select.value || preferred
      select.replaceChildren(
        ...runs.map((run) => element('option', { value: run.approvalId }, runText(run)))
      )
      const kept = runs.some(({ approvalId }) => approvalId === chosen)
      select.value = kept ? chosen : (runs[0]?.approvalId ?? '')
    }
    form.hidden = runs.length === 0
    if (shown && !runs.some(({ approvalId }) => approvalId === shown.asked.approvalId)) {
      clear()
      say(endedText(t), true)
    }
  }

  /** Asks for one page. Null when it was refused or is no longer wanted. */
  async function page(asked, cursor) {
    const turn = turns
    const id = crypto.randomUUID()
    request = id
    view.busy(true)
    const { approvalId, start, files, generationId } = asked
    // Losing the index of a run says nothing about the one that is open.
    const send = generationId ? askPlain : ask
    const answer = await send('explorer.observed', {
      requestId: id,
      approvalId,
      start,
      files,
      ...(generationId ? { generationId } : {}),
      ...(cursor ? { cursor } : {})
    })
    if (turn !== turns) {
      return null
    }
    request = null
    view.busy(false)
    if (!answer || answer.status === 'stale' || answer.status === 'unavailable') {
      refuse(answer?.reason, asked)
      return null
    }
    return answer
  }

  function add(path, { steps, spans, cursor }) {
    for (const step of steps) {
      path.steps.set(step.id, step)
    }
    for (const span of spans) {
      path.spans.set(span.id, span)
      if (span.outcome === 'reported_error') {
        path.failed.add(span.id)
      }
    }
    path.cursor = cursor
    path.nameOf = spanNames(path.spans, t)
  }

  function draw() {
    view.render(shown)
    changed()
  }

  async function show(asked) {
    clear()
    say(t('Loading…'))
    const first = await page(asked)
    if (!first) {
      return false
    }
    const path = {
      asked,
      name: asked.name,
      files: asked.files,
      answer: first,
      steps: new Map(),
      spans: new Map(),
      failed: new Set(first.failures.map(({ span }) => span))
    }
    add(path, first)
    // The tree is marked with every step or with none, so a half-read path never looks like a gap.
    while (path.cursor && path.steps.size < first.total.steps) {
      const next = await page(asked, path.cursor)
      if (!next) {
        return false
      }
      add(path, next)
    }
    shown = path
    recheck = setInterval(() => void list(), RECHECK_MS)
    draw()
    const { observed } = first.coverage.steps
    say(
      t('Recorded path from {name}: {observed} of {total} steps recorded.', {
        name: asked.name,
        observed,
        total: first.total.steps
      })
    )
    return true
  }

  function fill({ approvalId, files }) {
    preferred = approvalId
    select.value = approvalId
    field.value = files.join(', ')
  }

  async function loadSpans() {
    const path = shown
    const next = await page(path.asked, path.cursor)
    if (next) {
      add(path, next)
      draw()
      root.querySelector('h2').focus()
    }
  }

  async function evidence(ids) {
    const turn = turns
    const answer = await askPlain('explorer.evidence', { approvalId: shown.asked.approvalId, ids })
    if (turn !== turns) {
      return null
    }
    if (answer?.status !== 'ok') {
      refuse(answer?.reason)
      return null
    }
    return answer.spans
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const from = place()
    if (!from) {
      say(
        t('Select a capability or a place in the code first. The recorded path starts there.'),
        true
      )
      return
    }
    const files = field.value.split(',').flatMap((path) => path.trim() || [])
    void show({ approvalId: select.value, files, ...from })
  })

  return {
    list,
    clear,
    /** Shows a path that another part of the panel leads to, in the index of the run itself. */
    async open(asked, returnTo) {
      clear()
      const turn = turns
      await list()
      if (turn !== turns) {
        return
      }
      fill(asked)
      if (await show(asked)) {
        returnFocus = returnTo
        root.querySelector('h2').focus()
      }
    },
    /** For another project, or none. Its runs may not be named any more either. */
    reset() {
      clear()
      runs = []
      preferred = ''
      field.value = ''
      select.replaceChildren()
      form.hidden = true
    },
    /** What the run shows of an item of the tree, or null when the path on screen doesn't have it. */
    markOf({ kind, step, start }) {
      const isOfOther = shown?.asked.generationId && shown.asked.generationId !== generation()
      if (!shown || isOfOther || (kind !== 'step' && kind !== 'handler' && kind !== 'place')) {
        return null
      }
      const found =
        kind === 'step'
          ? shown.steps.get(step.id)
          : [...shown.steps.values()].find(
              ({ direction, to }) => direction === 'start' && to && placeOf(to) === placeOf(start)
            )
      return found ? { status: found.observation.status, words: stepWords(found, shown, t) } : null
    },
    /** The question to ask again after a reload. No answer is kept anywhere. */
    capture: () => shown?.asked ?? null,
    restore(asked) {
      const { approvalId, files, generationId = '' } = asked
      if (
        typeof approvalId !== 'string' ||
        !Array.isArray(files) ||
        typeof generationId !== 'string'
      ) {
        return
      }
      fill(asked)
      void show(asked)
    }
  }
}
