import { createModels } from '@earendil-works/pi-ai/models'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall
} from '@earendil-works/pi-ai/providers/faux'

const PLAN = 'plan:'
const LONG_ANSWER = 'A long answer that streams slowly. '.repeat(40)
const MAX_RESPONSES = 1_000

const textOf = (message) =>
  typeof message.content === 'string'
    ? message.content
    : message.content.map((part) => (part.type === 'text' ? part.text : '')).join('')

function toolCallFor(step) {
  const separator = step.indexOf(':')
  const [name, value] = [step.slice(0, separator), step.slice(separator + 1)]
  switch (name) {
    case 'read':
      return fauxToolCall('read_note', { name: value })
    case 'edit':
      return fauxToolCall('apply_edit', { operation: value })
    case 'wait':
      return fauxToolCall('wait', { seconds: Number(value) })
    case 'ci':
      return fauxToolCall('run_ci', { ref: value })
    case 'delegate':
      return fauxToolCall('subagent', { task: `${PLAN} ${value}` })
    case 'detach':
      return fauxToolCall('subagent', { task: `${PLAN} ${value}`, detach: true })
    case 'write': {
      const [path, ...rest] = value.split('=')
      return fauxToolCall('write_file', { path, content: rest.join('=') })
    }
    case 'readfile':
      return fauxToolCall('read_file', { path: value })
    default:
      throw new Error(`Unknown plan step: ${step}`)
  }
}

/** The steps of the newest plan and how many of them the transcript already answers. */
function progressThroughPlan(messages, repeatsInterrupted) {
  const start = messages.findLastIndex(
    (message) => message.role === 'user' && textOf(message).startsWith(PLAN)
  )
  const steps =
    start === -1
      ? []
      : textOf(messages[start])
          .slice(PLAN.length)
          .split('|')
          .map((step) => step.trim())
          .filter(Boolean)
  let index = 0
  let repeated = false
  for (const message of messages.slice(start + 1)) {
    if (message.role !== 'toolResult') {
      continue
    }
    if (repeatsInterrupted && !repeated && message.isError) {
      repeated = true
    } else {
      index += 1
      repeated = false
    }
  }
  return { steps, index }
}

/** Holds a stream when all of its answer is here and the library has not been told that it ended. */
function heldOnceAnswered(stream, hold) {
  const push = stream.push.bind(stream)
  stream.push = (event) => {
    if (event.type === 'done') {
      hold()
    }
    push(event)
  }
  return stream
}

/**
 * A deterministic model: what it answers follows only from the transcript, so a restarted worker
 * gets the same behavior. `repeatsInterrupted` asks once more for a call that failed, as real
 * models often do.
 */
export function createStandInModels({ world, hold, repeatsInterrupted, tokensPerSecond }) {
  const answer = ({ messages }) => {
    world.log('provider.call')
    hold('model:requested')
    const { steps, index } = progressThroughPlan(messages, repeatsInterrupted)
    const step = steps[index]
    if (step === undefined || step === 'stream') {
      const seen = messages.filter((message) => message.role === 'user').length
      return fauxAssistantMessage(
        step
          ? LONG_ANSWER
          : `Practice reply: no AI model was called. Finished after ${seen} user messages.`
      )
    }
    return fauxAssistantMessage(toolCallFor(step), { stopReason: 'toolUse' })
  }
  const faux = fauxProvider({ tokensPerSecond })
  faux.setResponses(Array.from({ length: MAX_RESPONSES }, () => answer))
  const models = createModels()
  models.setProvider({
    ...faux.provider,
    streamSimple: (...request) =>
      heldOnceAnswered(faux.provider.streamSimple(...request), () => hold('model:answered'))
  })
  return { models, model: { provider: faux.provider.id, modelId: faux.models[0].id } }
}
