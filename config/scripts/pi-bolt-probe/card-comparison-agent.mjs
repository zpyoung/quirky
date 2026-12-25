// The scripted agent of the comparison. It follows the rules that really are in the request it gets,
// and reads a person's prose without a mistake, so whatever goes wrong is the machinery's.

import { CORRECTION } from './card-comparison-tasks.mjs'
import { contentOf, recordsIn, resultText, saidBy } from './decision-cases.mjs'

const RULES = {
  'on-request': 'Call it only when the user asks for a card',
  automatic: 'You may call it without being asked'
}

/** When a request lets the agent show a card: never where it isn't offered the tool. */
export function modeIn({ tools = [] }) {
  const rules = tools.find(({ name }) => name === 'present')?.description
  if (rules === undefined) {
    return 'text'
  }
  const mode = Object.keys(RULES).find((each) => rules.includes(RULES[each]))
  if (!mode || !rules.includes('When the user wants plain text or prose')) {
    throw new Error('the request offers cards without the rules for them')
  }
  return mode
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
    const mode = modeIn(body)
    const mayShow =
      task.reports &&
      task.wants !== 'text' &&
      ((mode === 'on-request' && task.wants === 'card') ||
        (mode === 'automatic' && (task.wants === 'card' || task.fits)))
    return (mayShow && showNext(body)) || { text: task.prose }
  }
}
