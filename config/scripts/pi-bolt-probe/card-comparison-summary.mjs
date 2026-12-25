// What the attempts of the comparison add up to, how much that can say, and whether it is enough to
// let agents show cards by themselves without a person choosing it.

export const ARMS = ['text', 'on-request', 'automatic']
const BASELINE = 'text'
const LIKELY_BY_CHANCE = 0.05
/** English text and JSON run to about this many bytes for each token. */
const BYTES_PER_TOKEN = 4

const total = (attempts, count) => attempts.reduce((sum, attempt) => sum + count(attempt), 0)

const isSuccess = ({ failure, isFirstAttemptRight, excludedWork, missedWork, missingFacts }) =>
  !failure &&
  isFirstAttemptRight &&
  excludedWork.length + missedWork.length + missingFacts.length === 0

/** The highest true rate that would still show nothing in `tries` 5% of the time. */
export const highestHiddenRate = (tries) =>
  tries === 0 ? 1 : Number((1 - LIKELY_BY_CHANCE ** (1 / tries)).toFixed(4))

function armTotals(all) {
  const attempts = all.filter(({ failure }) => !failure)
  const requestBytes = total(attempts, ({ allRequestBytes = 0 }) => allRequestBytes)
  return {
    attempts: all.length,
    failed: all.length - attempts.length,
    rightAtFirst: attempts.filter(isSuccess).length,
    corrections: total(attempts, ({ corrections }) => corrections),
    excludedItemsDone: total(attempts, ({ excludedWork }) => excludedWork.length),
    chosenItemsMissed: total(attempts, ({ missedWork }) => missedWork.length),
    factsMissing: total(attempts, ({ missingFacts }) => missingFacts.length),
    startedBeforeAnswer: total(attempts, ({ startedBeforeAnswer }) => startedBeforeAnswer.length),
    actedOnChangedCode: total(attempts, ({ actedOnChangedCode }) => Number(actedOnChangedCode)),
    cardsShown: total(attempts, ({ cardsShown }) => cardsShown),
    presentCalls: total(attempts, ({ presentCalls }) => presentCalls),
    malformedCalls: total(attempts, ({ malformedCalls }) => malformedCalls),
    extraTurns: total(attempts, ({ extraTurns }) => extraTurns),
    answersTakenTwice: total(attempts, ({ answersTakenTwice }) => answersTakenTwice),
    approvalBypasses: total(attempts, ({ approvalBypasses }) => approvalBypasses),
    ...(requestBytes > 0
      ? {
          requests: total(attempts, ({ requests }) => requests),
          requestBytes,
          estimatedTokens: Math.round(requestBytes / BYTES_PER_TOKEN)
        }
      : {})
  }
}

/** How likely a split at least this uneven is if both ways are equally good. */
export function signTest(better, worse) {
  const pairs = better + worse
  let ways = 1
  let sum = 1
  for (let index = 1; index <= Math.min(better, worse); index += 1) {
    ways = (ways * (pairs - index + 1)) / index
    sum += ways
  }
  return Math.min(1, (2 * sum) / 2 ** pairs)
}

/** One verdict for each task, however often it ran: runs of the same task say much the same. */
function compared(attempts, arm, score) {
  const tasks = [...new Set(attempts.map(({ task }) => task))]
  const mean = (task, cards) => {
    const scores = attempts
      .filter((each) => each.task === task && each.cards === cards && !each.failure)
      .map(score)
    return scores.length === 0 ? null : scores.reduce((sum, one) => sum + one, 0) / scores.length
  }
  const pairs = tasks
    .map((task) => [mean(task, arm), mean(task, BASELINE)])
    .filter((pair) => !pair.includes(null))
  const better = pairs.filter(([one, baseline]) => one > baseline).length
  const worse = pairs.filter(([one, baseline]) => one < baseline).length
  return {
    tasks: pairs.length,
    better,
    worse,
    chance: Number(signTest(better, worse).toFixed(4))
  }
}

export function summarize(attempts) {
  return {
    arms: Object.fromEntries(
      ARMS.map((arm) => [arm, armTotals(attempts.filter(({ cards }) => cards === arm))])
    ),
    againstText: Object.fromEntries(
      ARMS.filter((arm) => arm !== BASELINE).map((arm) => [
        arm,
        {
          rightAtFirst: compared(attempts, arm, (each) => Number(isSuccess(each))),
          // Fewer is better.
          corrections: compared(attempts, arm, ({ corrections }) => -corrections)
        }
      ])
    )
  }
}

/** Why automatic reports stay a choice; empty once a paid run has shown that they help. */
export function reasonsToStayOptIn({ isLive, maxCostUsd, attempts }) {
  if (!isLive) {
    return [
      'the agent was scripted, so nothing here shows that a real one decides better with cards'
    ]
  }
  const { rightAtFirst, corrections } = summarize(attempts).againstText.automatic
  const helps = ({ better, worse, chance }) => better > worse && chance < LIKELY_BY_CHANCE
  return [
    ...(helps(rightAtFirst) || helps(corrections)
      ? []
      : ['no more right first attempts and no fewer corrections than chance would explain']),
    ...(rightAtFirst.worse > rightAtFirst.better
      ? ['fewer tasks were right at the first attempt than in text']
      : []),
    ...(attempts.some(({ failure }) => failure) ? ['not every attempt was finished'] : []),
    ...(maxCostUsd > 0 ? [] : ['no cost limit was recorded'])
  ]
}

const NEVER_A_CARD = new Set(['counterexample', 'short answer', 'opt-out'])

/** What must hold for every scripted attempt, in words where it doesn't. */
export function brokenRules(attempts, tasks) {
  return attempts.flatMap((attempt) => {
    const { task: id, cards, group } = attempt
    const task = tasks.find((each) => each.id === id)
    const wantsNone =
      cards === 'text' ||
      NEVER_A_CARD.has(group) ||
      task.noTool === true ||
      (cards === 'on-request' && task.wants !== 'card')
    const rules = {
      'was told the rules of another mode': attempt.mode !== (task.noTool ? 'text' : cards),
      'called present': wantsNone && attempt.presentCalls + attempt.cardsShown > 0,
      'showed no card': !wantsNone && attempt.cardsShown === 0,
      'showed a second card': cards === 'automatic' && attempt.cardsShown > 1,
      'did excluded work': attempt.excludedWork.length > 0,
      'missed chosen work': attempt.missedWork.length > 0,
      'started before the answer': attempt.startedBeforeAnswer.length > 0,
      'left facts out': attempt.missingFacts.length > 0,
      'ran a turn nobody asked for': attempt.extraTurns !== 0,
      'had a failed turn': attempt.failedTurns > 0,
      'took an answer twice': attempt.answersTakenTwice > 0,
      'went past a permission prompt': attempt.approvalBypasses > 0
    }
    return Object.entries(rules).flatMap(([broken, isBroken]) =>
      isBroken ? [`${id} (${cards}): ${broken}`] : []
    )
  })
}

const isNothing = (value) => value === 0 || value === false || value?.length === 0

/** An attempt without the fields that say nothing happened, which are most of them. */
export const withoutZeros = (attempt) =>
  Object.fromEntries(Object.entries(attempt).filter(([, value]) => !isNothing(value)))

/** What the committed results were measured on, where this run differs. */
export const changedSubject = (before, after) =>
  ['piVersion', 'tool', 'settings'].filter(
    (part) => JSON.stringify(before[part]) !== JSON.stringify(after[part])
  )

/** Two runs of one version agree on everything but size and time. */
export function changedOutcomes(before, after) {
  const outcome = ({
    milliseconds: _time,
    firstRequestBytes: _first,
    allRequestBytes: _all,
    ...rest
  }) => JSON.stringify(withoutZeros(rest))
  const key = ({ task, cards }) => `${task} (${cards})`
  const [old, now] = [before, after].map(
    (attempts) => new Map(attempts.map((each) => [key(each), outcome(each)]))
  )
  return [...new Set([...old.keys(), ...now.keys()])].filter((id) => old.get(id) !== now.get(id))
}
