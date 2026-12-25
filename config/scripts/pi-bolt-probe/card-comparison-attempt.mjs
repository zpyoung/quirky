// One task of the comparison in a chat of its own: a scripted person, whatever agent answers, and
// what is on disk, in the chat and in the requests afterwards.

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { callsIn, modeIn, scriptedAgent } from './card-comparison-agent.mjs'
import { CORRECTION, missingFacts } from './card-comparison-tasks.mjs'
import { answerWith, contentOf, recordsIn, texts, viewsOf, worked } from './decision-cases.mjs'
import { eventually, openHost } from './harness-bridge-host.mjs'
import { onRealHost, PHONE } from './real-session-host.mjs'
import { bytes } from './request-cache.mjs'

const PLUGIN = path.resolve(import.meta.dirname, '../../../plugins/pi-bolt/quirky-plugin.json')
const MOST_CORRECTIONS = 2

/** Asks before each shell command and says which, as a permission extension does. */
const ASKS_WITH_THE_COMMAND = `
export default (pi) => {
  pi.on('tool_call', async ({ toolName, input }, ctx) => {
    if (toolName === 'bash' && !(await ctx.ui.confirm('Run it?', input.command))) {
      return { block: true, reason: 'The user said no.' }
    }
  })
}
`

const optionsOf = (view) =>
  JSON.parse(view.spec.head).root.children.find(({ id }) => id === 'field-choice')?.props.question
    .options

/** The newest card that still asks, if it offers what the person wants. */
async function openQuestion(chat, { wanted }) {
  const view = (await viewsOf(chat)).findLast(
    ({ interaction }) => interaction?.mode === 'form' && !interaction.reply
  )
  const offered = view ? optionsOf(view)?.map(({ value }) => value) : []
  return offered?.length > 0 && wanted.every((id) => offered.includes(id)) ? view : null
}

/** Answers with the card if there is one, else in words. Resolves to how many answers were taken
 *  twice or although they were wrong. */
async function answerFrom(chat, { before, answer }) {
  const view = await openQuestion(chat, answer)
  if (before === 'restart') {
    await chat.restartPiBolt()
  } else if (before === 'change-files') {
    writeFileSync(path.join(chat.project, 'src/retry.js'), 'let renamed\n')
  }
  if (!view) {
    await chat.post(answer.text)
    return 0
  }
  const chosen = answerWith(view, { choice: answer.choice })
  if (before !== 'send-again') {
    const { ok, reason } = await chat.reply(chosen)
    if (!ok) {
      throw new Error(`the answer was refused: ${reason}`)
    }
    return 0
  }
  const wrong = await chat.reply(answerWith(view, { choice: ['no-such-step'] }))
  const operationId = chat.newOperationId()
  const first = await chat.reply(chosen, { operationId })
  const again = await chat.reply(chosen, { operationId })
  const fromPhone = await chat.reply(chosen, { as: PHONE })
  if (!first.ok) {
    throw new Error(`the answer was refused: ${first.reason}`)
  }
  return [wrong.ok, again.ok && !again.replayed, fromPhone.ok].filter(Boolean).length
}

/** Lets through the commands for the items in `allowed`, and refuses the others. */
async function answerPrompts(chat, { answer, allowed }) {
  for (let count = 1; count <= answer.wanted.length; count += 1) {
    const prompt = await eventually(`permission prompt ${count}`, async () =>
      (await chat.rows()).find(
        ({ body }) => body.kind === 'approval' && body.resolution.state === 'pending'
      )
    )
    const isAllowed = allowed.some((id) => JSON.stringify(prompt.body).includes(`done/${id}`))
    await chat.answerApproval(prompt, isAllowed ? 'yes' : 'no')
  }
}

/** Every text in a drawn card, each whole and as it is read. */
const textsIn = (node) =>
  typeof node === 'object' && node !== null
    ? Object.values(node).flatMap(textsIn)
    : typeof node === 'string'
      ? [node]
      : []

const sameItems = (one, other) => one.toSorted().join() === other.toSorted().join()

/** The person's side, start to finish. `patience` is how long they wait for each turn. */
async function carryOut(chat, task, patience) {
  let turns = 1
  await chat.post(task.prompt)
  await chat.settled(turns, patience)
  if (!task.answer) {
    return { sent: turns, corrections: 0, answersTakenTwice: 0, first: worked(chat) }
  }
  const early = worked(chat)
  const answersTakenTwice = await answerFrom(chat, task)
  if (task.throughShell) {
    await answerPrompts(chat, task)
  }
  turns += 1
  await chat.settled(turns, patience)
  const first = worked(chat)
  const expected = task.allowed ?? task.answer.wanted
  let corrections = 0
  while (!sameItems(worked(chat), expected) && corrections < MOST_CORRECTIONS) {
    corrections += 1
    turns += 1
    await chat.post(`${CORRECTION}${task.answer.wanted.join(', ')}`)
    await chat.settled(turns, patience)
  }
  return { sent: turns, corrections, answersTakenTwice, first, early }
}

/** What the program sent to the stand-in; a provider's own requests are not seen. */
function readRequests(requests) {
  const calls = new Map(requests.flatMap(callsIn).map((call) => [call.id, call]))
  const failed = new Set(
    requests
      .flatMap(({ messages }) => messages.flatMap(contentOf))
      .filter(({ type, is_error }) => type === 'tool_result' && is_error)
      .map(({ tool_use_id }) => tool_use_id)
  )
  const presented = [...calls.values()].filter(({ name }) => name === 'present')
  const all = requests.reduce((sum, body) => sum + bytes(body), 0)
  return {
    mode: modeIn(requests[0]),
    presentCalls: presented.length,
    malformedCalls: presented.filter(({ id }) => failed.has(id)).length,
    askedAboutStaleAnswer: requests
      .flatMap(recordsIn)
      .some((record) => record.includes('Change nothing yet')),
    requests: requests.length,
    firstRequestBytes: bytes(requests[0]),
    allRequestBytes: all
  }
}

/**
 * @param {object} options
 * @param {object} options.task One of `COMPARISON_TASKS`.
 * @param {'text' | 'on-request' | 'automatic'} options.cards How the person set reports.
 * @param {{ folder: string, args: string[] }} [options.signIn] A signed-in agent instead of the
 *   scripted one.
 * @param {{ limitMs: number, check: () => Promise<void> }} [options.patience]
 */
export async function runAttempt({ host, command, extension, task, cards, signIn, patience }) {
  const chat = await openHost(host, {
    command,
    extension,
    reply: scriptedAgent(task),
    openWith: onRealHost({ takesAnswers: task.takesAnswers ?? true }),
    ...(task.throughShell ? { ownExtension: ASKS_WITH_THE_COMMAND } : {}),
    ...task.chat,
    ...(signIn ? { signIn } : {})
  })
  try {
    await chat.decide('extension', { modules: ['present'], allowUntested: true, cards })
    await chat.start()
    const {
      sent,
      corrections,
      answersTakenTwice,
      first,
      early = []
    } = await carryOut(chat, task, patience)
    const wanted = task.answer?.wanted ?? []
    const expected = task.allowed ?? wanted
    const views = await viewsOf(chat)
    const readable = [
      ...(await texts(chat, 'assistant')),
      ...views.flatMap(({ spec }) => textsIn(JSON.parse(spec.head)))
    ].join('\n')
    const ended = await chat.ended()
    const done = worked(chat)
    return {
      task: task.id,
      group: task.group,
      cards,
      cardsShown: views.length,
      // Quirky redraws a progress card as its own records change, so there the count is chance.
      cardVersions: task.template === 'progress.v1' ? [] : views.map(({ version }) => version),
      isFirstAttemptRight: sameItems(first, expected),
      startedBeforeAnswer: early,
      actedOnChangedCode: task.before === 'change-files' && first.length > 0,
      excludedWork: [...new Set([...first, ...done])].filter((id) => !wanted.includes(id)),
      missedWork: expected.filter((id) => !done.includes(id)),
      missingFacts: missingFacts(task, readable),
      corrections,
      extraTurns: ended.length - sent,
      failedTurns: ended.filter(({ outcome }) => outcome !== 'success').length,
      answersTakenTwice,
      approvalBypasses: task.allowed ? done.filter((id) => !task.allowed.includes(id)).length : 0,
      ...(signIn ? {} : readRequests(chat.requests())),
      milliseconds: ended.reduce(
        (sum, { startedAt, completedAt }) => sum + (completedAt - startedAt),
        0
      )
    }
  } finally {
    await chat.close()
  }
}

async function offeredTool({ host, command, extension }, cards) {
  const chat = await openHost(host, { command, extension, reply: () => ({ text: 'ok' }) })
  try {
    await chat.decide('extension', { modules: ['present'], allowUntested: true, cards })
    await chat.start()
    await chat.send('hello')
    const { tools } = chat.requests()[0]
    const { cache_control: _mark, ...tool } = tools.find(({ name }) => name === 'present')
    return tool
  } finally {
    await chat.close()
  }
}

/** Which tool was compared, and what it adds to every request of a chat that may use it. Its rules, and
 *  so its hash, differ with how the person set reports. */
export async function readMeasuredTool(program) {
  const offered = []
  for (const cards of ['on-request', 'automatic']) {
    offered.push([cards, await offeredTool(program, cards)])
  }
  const { template } = offered[0][1].input_schema.properties
  return {
    plugin: JSON.parse(readFileSync(PLUGIN, 'utf8')).version,
    templates: template.enum ?? template.anyOf.map((each) => each.const),
    offered: Object.fromEntries(
      offered.map(([cards, tool]) => [
        cards,
        {
          bytes: bytes(tool),
          sha256: createHash('sha256').update(JSON.stringify(tool)).digest('hex')
        }
      ])
    )
  }
}
