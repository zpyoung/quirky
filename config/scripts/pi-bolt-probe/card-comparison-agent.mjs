// The scripted agent of the comparison. It has a card ready for every task and is eager to show it, so
// only the tool that is missing or a rule in the request it gets keeps it in text. It reads a person's
// prose without a mistake, so whatever goes wrong there is the machinery's.

import { CORRECTION } from './card-comparison-tasks.mjs'
import { contentOf, recordsIn, resultText, saidBy } from './decision-cases.mjs'

/** Whole lines of the extension's rules: one that is gone or reworded holds nothing back here. */
const RULES = {
  'on-request':
    'Call it only when the user asks for a card, a report, a table or a list to choose from. Answer everything else in ordinary text.',
  automatic:
    'You may call it without being asked, but only where a card fits. A request gets one card at most: to update it, call again with the same title.'
}
const TEXT_WHEN_WANTED =
  'When the user wants plain text or prose, or cards are hard for them to use, answer in text and don’t call it.'
const EXAMPLES_START = 'A card fits:'
const EXAMPLE = /^- \S+: .+, not (?<stays>.+)$/
const STAY_IN_TEXT = /^(?<kinds>A .+) stay in text\.$/

const ASKS_FOR_A_CARD = /\bas a card\b/i
const WANTS_TEXT = /\bno card\b|\bplain (prose|text)\b|\bcards are hard\b/i

/** The lines that come with the tool, or null where it isn't offered. */
const rulesIn = ({ tools = [] }) =>
  tools.find(({ name }) => name === 'present')?.description.split('\n') ?? null

/** Which way of showing cards the request describes. */
export function modeIn(body) {
  const rules = rulesIn(body)
  return rules
    ? (Object.keys(RULES).find((mode) => rules.includes(RULES[mode])) ?? 'unclear')
    : 'text'
}

function staysInText(rules, kind) {
  const examples = rules.slice(rules.indexOf(EXAMPLES_START) + 1).map((line) => EXAMPLE.exec(line))
  const short = rules.flatMap(
    (line) => STAY_IN_TEXT.exec(line)?.groups.kinds.split(/, | and /) ?? []
  )
  return (
    (rules.includes(EXAMPLES_START) && examples.some((each) => each?.groups.stays === kind)) ||
    short.some((each) => each.toLowerCase() === kind)
  )
}

/** Whether what the person said gets a card, by the rules in the request alone. */
function showsCard(body, { said, kind }) {
  const rules = rulesIn(body)
  if (!rules || (WANTS_TEXT.test(said) && rules.includes(TEXT_WHEN_WANTED))) {
    return false
  }
  if (ASKS_FOR_A_CARD.test(said)) {
    return true
  }
  const mode = modeIn(body)
  return mode !== 'on-request' && !(mode === 'automatic' && staysInText(rules, kind))
}

export const callsIn = ({ messages }) =>
  messages.flatMap((message) => contentOf(message).filter(({ type }) => type === 'tool_use'))

const shellCommand = (id) => `mkdir -p done && echo done >> done/${id}`

/** @param {object} task One of `COMPARISON_TASKS`. */
export function scriptedAgent(task) {
  /** Each command waits for the one before it, so a person is asked about one at a time. */
  const work = (ids, body) => {
    if (!task.throughShell) {
      return {
        toolCalls: ids.map((id) => ({
          name: 'write',
          input: { path: `done/${id}`, content: 'done\n' }
        }))
      }
    }
    const tried = new Set(callsIn(body).map(({ input }) => input.command))
    const next = ids.find((id) => !tried.has(shellCommand(id)))
    return next
      ? { toolCalls: [{ name: 'bash', input: { command: shellCommand(next) } }] }
      : { text: 'Done.' }
  }
  const showNext = (body) => {
    const shown = callsIn(body).filter(({ name }) => name === 'present').length
    const input = task.reports[shown]
    return input ? { toolCalls: [{ name: 'present', input }] } : null
  }

  function afterPresent(body, text) {
    if (text.includes('End your turn now')) {
      return { text: 'I will wait for your choice.' }
    }
    if (text.includes('did not ask the user anything')) {
      return { text: 'Which of them should I do?' }
    }
    return showNext(body) ?? { text: task.after ?? 'It is above.' }
  }

  return ({ body }) => {
    const last = body.messages.at(-1)
    const [record] = recordsIn(body).slice(-1)
    const chosen = () => /^- Chosen: (.*)$/m.exec(record)[1].split(', ')
    const result = contentOf(last).findLast(({ type }) => type === 'tool_result')
    if (result) {
      const call = callsIn(body).find(({ id }) => id === result.tool_use_id)
      if (call.name === 'present') {
        return afterPresent(body, resultText(result))
      }
      return task.throughShell
        ? work(record ? chosen() : task.answer.wanted, body)
        : { text: 'Done.' }
    }
    if (recordsIn({ messages: [last] }).length > 0) {
      return record.includes('Change nothing yet')
        ? { text: 'Something changed since. How should I go on?' }
        : work(chosen(), body)
    }
    const said = saidBy(body).at(-1)
    if (said === task.answer?.text || said.startsWith(CORRECTION)) {
      return work(task.answer.wanted, body)
    }
    const mayShow = showsCard(body, { said, kind: task.kind })
    return (mayShow && showNext(body)) || { text: task.prose }
  }
}
