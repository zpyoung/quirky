import { MAX_REST_MS, restingUntil } from './question-rest.js'

const FAILED = { status: 'failed' }

const keyOf = ({ objectiveId, requirementId = null, scenarioId = null }) =>
  JSON.stringify([objectiveId, requirementId, scenarioId])

const questionOf = ({ scope: { objectiveId }, requirementId, scenarioId }) => ({
  objectiveId,
  requirementId,
  ...(scenarioId === null ? {} : { scenarioId })
})

/** Whether runs of this workspace are held against the rule of a link. */
const isRuled = ({ counts, expects, reason }) =>
  counts && expects !== null && reason !== 'not_in_workspace'

const ruledLinks = (links) => links.filter(isRuled).map(({ mappingId }) => mappingId)

const runsIn = (listed) => (listed?.status === 'ok' ? JSON.stringify(listed.runs) : null)

/** What an answer says about one requirement, by rules that the list on the screen has as well. */
function entriesOf({ requirementId, scenarioId, links, linksOmitted }, { scenarios }) {
  const ruled = ruledLinks(links)
  return scenarios.filter(
    (one) =>
      one.requirementId === requirementId &&
      one.scenarioId === scenarioId &&
      (linksOmitted > 0 || ruled.includes(one.rule.mappingId))
  )
}

/** Whether nothing about this requirement was cut from the answer for its whole objective. */
function isWhole(row, { scenarios, findings, omitted }) {
  const own = entriesOf(row, { scenarios })
  const shown = new Set(findings.map(({ id }) => id))
  return own.length === 0
    ? omitted.scenarios === 0
    : own.every(({ counterexamples }) => counterexamples.every((id) => shown.has(id)))
}

/**
 * What recorded runs show about the approved scenarios on the screen. It is asked for beside the
 * list, which never waits for it, and dropped as a whole once a run behind it may not be read.
 */
export function createObservedRequirements({ ask, askPlain, changed }) {
  /** What the list shows, or null while it shows nothing that runs could be held against. */
  let asked = null
  let answers = new Map()
  /** The runs that could be read when the answers were asked for. */
  let runs = null
  let turns = 0
  let request = null
  let isReading = false
  let restUntil = 0

  /** Starts a turn, and stops the question that the last one still waits for. */
  function nextTurn() {
    turns += 1
    if (request) {
      void askPlain('explorer.cancel', { target: request })
      request = null
    }
    return turns
  }

  /** Without a list nobody knows that the runs behind an answer may still be read. */
  function hasChanged(listed) {
    const now = runsIn(listed)
    return now === null || now !== runs
  }

  /** A list without any rule isn't drawn again for an answer that has nothing to add. */
  const isShown = () =>
    asked !== null &&
    (asked.ruled.length > 0 || [...answers.values()].some(({ rules }) => rules?.total > 0))

  /** The next question: the whole objective, then each open requirement that has no room in it. */
  function missing(held) {
    const { objectiveId, rows } = asked
    if (objectiveId !== null && !held.has(keyOf({ objectiveId }))) {
      return { objectiveId }
    }
    const open = rows.find((row) => {
      const all = held.get(keyOf({ objectiveId: row.scope.objectiveId }))
      const isKnown = held.has(keyOf(questionOf(row))) || !row.links.some(isRuled)
      return !isKnown && (all === undefined || (all.status === 'ok' && !isWhole(row, all)))
    })
    return open ? questionOf(open) : null
  }

  async function answerTo(of, turn) {
    // A comparison names its own two versions, so nothing says which index is chosen here.
    const send = asked.versions.contextId ? askPlain : ask
    let answer = null
    for (let tries = 0; tries < 2; tries += 1) {
      const id = crypto.randomUUID()
      request = id
      answer = await send('explorer.drift', { requestId: id, ...asked.versions, of })
      if (turn !== turns) {
        return null
      }
      request = null
      if (answer?.status !== 'stale') {
        break
      }
    }
    return answer?.status === 'ok' ? answer : FAILED
  }

  /** What is on the screen stays while it is only looked at again. */
  async function read({ keeps = false, silent = false } = {}) {
    const turn = nextTurn()
    isReading = true
    const next = new Map()
    if (!keeps) {
      const had = isShown()
      answers = next
      if (had) {
        changed()
      }
    }
    const listed = await askPlain('explorer.runs')
    if (turn !== turns) {
      return
    }
    if (hasChanged(listed) && answers !== next && answers.size > 0) {
      // They can be about a run that is gone, and the next ones can take long.
      const had = isShown()
      answers = new Map()
      if (had) {
        changed()
      }
    }
    runs = runsIn(listed)
    const began = performance.now()
    const before = JSON.stringify([...answers])
    await fill(next, turn)
    if (turn !== turns) {
      return
    }
    answers = next
    // Without a rule there is nothing to see that could be out of date.
    restUntil = isShown() ? restingUntil(began) : performance.now() + MAX_REST_MS
    if (isShown() && !(silent && before === JSON.stringify([...next]))) {
      changed()
    }
  }

  async function fill(held, turn) {
    isReading = true
    for (let of = missing(held); of; of = missing(held)) {
      const answer = await answerTo(of, turn)
      if (turn !== turns) {
        return
      }
      held.set(keyOf(of), answer)
      if (held === answers && isShown()) {
        changed()
      }
    }
    isReading = false
  }

  function clear() {
    nextTurn()
    asked = null
    answers = new Map()
    runs = null
    isReading = false
    restUntil = 0
  }

  return {
    clear,
    /** Follows what the list shows now: its versions, its objective, its links and its open rows. */
    async follow({ versions, generationId, objectiveId, approvalRevision, rows, links }) {
      const last = asked
      const ruled = ruledLinks(links)
      asked = { versions, generationId, objectiveId, approvalRevision, rows, ruled }
      const isSame = (one) => JSON.stringify(last?.[one]) === JSON.stringify(asked[one])
      if (['versions', 'generationId', 'objectiveId'].some((one) => !isSame(one))) {
        await read()
      } else if (!isSame('approvalRevision') || !isSame('ruled')) {
        await read({ keeps: true })
      } else if (!isReading && missing(answers)) {
        const turn = turns
        const filled = fill(answers, turn)
        changed()
        await filled
        if (turn === turns) {
          changed()
        }
      }
    },
    /** Drops the answers with a run that is gone, and looks again at what stayed when it is due. */
    async recheck() {
      if (!asked || (isReading && runs === null)) {
        return
      }
      const turn = turns
      if (isShown()) {
        const listed = await askPlain('explorer.runs')
        if (turn !== turns) {
          return
        }
        if (hasChanged(listed)) {
          await read()
          return
        }
      }
      if (!isReading && performance.now() >= restUntil) {
        await read({ keeps: true, silent: true })
      }
    },
    /** What runs show about one requirement, or null when no rule of it is held against any. */
    of(row) {
      const found = [questionOf(row), { objectiveId: row.scope.objectiveId }].flatMap(
        (of) => answers.get(keyOf(of)) ?? []
      )
      const answer = found.find(({ status }) => status === 'ok')
      const entries = answer ? entriesOf(row, answer) : []
      if (entries.length > 0) {
        return { state: 'ready', entries, answer }
      }
      if (!row.links.some(isRuled)) {
        return null
      }
      return isReading
        ? { state: 'loading' }
        : found.length > 0 && !answer
          ? { state: 'failed' }
          : null
    },
    /** The scenarios of the chosen objective that a run disagrees with. */
    disagreements() {
      const answer = answers.get(keyOf({ objectiveId: asked?.objectiveId }))
      const against = (answer?.scenarios ?? []).filter(
        ({ counterexamples }) => counterexamples.length > 0
      )
      // One scenario can be linked to several functions that each have a rule.
      return [...new Map(against.map((one) => [one.scenarioId, one])).values()]
    }
  }
}
