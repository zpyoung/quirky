import {
  defineHarnessModule,
  HarnessBridgeError,
  type DelegatedTaskRequest,
  type HarnessModuleBridge,
  type HarnessToolResult
} from '@quirky/plugin-sdk/harness-bridge'
import { list, member, text } from './pi-event-values'

const TOOL = 'delegate'
const WAIT_MS = 20_000
/** Longer than Quirky takes for a whole wait. */
const ANSWER_MS = 28_000
const RETRIES = 5
const RETRY_PAUSE_MS = 1_000

const KINDS = ['investigate', 'review', 'edit'] as const
const TOOLS = ['read', 'grep', 'find', 'ls', 'edit', 'write'] as const

/** So one agent alone stays useful, and nobody takes its own word for a review. */
const ALONE =
  'Carry on by yourself. If this leaves out an independent review, tell the person which one is missing and why.'

const string = (description: string) => ({ type: 'string', description })

const TASK = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'title', 'question', 'deliverable'],
  properties: {
    kind: {
      type: 'string',
      enum: KINDS,
      description:
        'investigate and review only read. edit works in its own copy and gives you a patch; nothing is applied.'
    },
    title: string('a few words that name it'),
    question: string('everything it needs to know; it can’t see this chat'),
    deliverable: string('what its answer must hold'),
    paths: {
      type: 'array',
      items: { type: 'string' },
      maxItems: 16,
      description: 'the files and folders in the workspace it may use; leave out for all of it'
    },
    tools: { type: 'array', items: { type: 'string', enum: TOOLS } },
    model: string('another model than yours, as provider/model'),
    minutes: { type: 'number', exclusiveMinimum: 0, maximum: 15 },
    budgetUsd: { type: 'number', exclusiveMinimum: 0, maximum: 5 },
    reviews: string(
      'review: the id of the finished edit task to review; leave out for the workspace'
    )
  }
}

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: { type: 'string', enum: ['start', 'results', 'stop'] },
    tasks: { type: 'array', items: TASK, minItems: 1, maxItems: 4, description: 'start' },
    background: {
      type: 'boolean',
      description:
        'start: carry on without waiting. The results come with a later message, or ask with results.'
    },
    delegation: string('results, stop: the id that start gave'),
    task: string('stop: only this task')
  }
}

type Bridge = HarnessModuleBridge<'delegation'>
type Call = { toolCallId: string; signal?: AbortSignal | undefined }
type Answer = Awaited<ReturnType<typeof started>>

const answer = (said: string, isError = false): HarnessToolResult => ({
  text: said,
  details: {},
  isError
})
const number = (value: unknown): number | undefined =>
  typeof value === 'number' ? value : undefined

function taskFrom(value: unknown): DelegatedTaskRequest | null {
  const kind = KINDS.find((known) => known === member(value, 'kind'))
  const title = text(member(value, 'title'))
  const question = text(member(value, 'question'))
  const deliverable = text(member(value, 'deliverable'))
  if (!kind || !title || !question || !deliverable) {
    return null
  }
  const tools = member(value, 'tools')
  const [model, reviews] = [text(member(value, 'model')), text(member(value, 'reviews'))]
  const [minutes, budgetUsd] = [
    number(member(value, 'minutes')),
    number(member(value, 'budgetUsd'))
  ]
  return {
    kind,
    title,
    question,
    deliverable,
    paths: list(member(value, 'paths')).flatMap((path) => text(path) ?? []),
    ...(tools === undefined ? {} : { tools: TOOLS.filter((tool) => list(tools).includes(tool)) }),
    ...(model ? { model } : {}),
    ...(reviews ? { reviews } : {}),
    ...(minutes === undefined ? {} : { minutes }),
    ...(budgetUsd === undefined ? {} : { budgetUsd })
  }
}

/** Asks again while the connection is away: Quirky knows a call by its ID and does nothing twice. */
async function insisting<T>(ask: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  for (let tried = 1; ; tried += 1) {
    try {
      return await ask()
    } catch (error) {
      const away =
        error instanceof HarnessBridgeError &&
        (error.code === 'disconnected' || error.code === 'expired')
      if (!away || tried > RETRIES || signal?.aborted) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_PAUSE_MS))
    }
  }
}

function started(
  bridge: Bridge,
  request: { tasks: DelegatedTaskRequest[]; background: boolean },
  { toolCallId, signal }: Call
) {
  return insisting(
    () =>
      bridge.request(
        'start',
        { callId: toolCallId, ...request, leadTools: [...bridge.tools.getActiveTools()] },
        { timeoutMs: ANSWER_MS, signal }
      ),
    signal
  )
}

/** Waits for the results, however long the tasks take: each has a deadline of its own. */
async function finished(
  bridge: Bridge,
  id: string | null,
  { toolCallId, signal }: Call
): Promise<Answer> {
  for (;;) {
    const latest = await insisting(
      () =>
        bridge.request(
          'results',
          { callId: toolCallId, id, waitMs: WAIT_MS },
          { timeoutMs: ANSWER_MS, signal }
        ),
      signal
    )
    if (latest.status !== 'running') {
      return latest
    }
  }
}

const told = ({ status, text: said }: Answer): HarnessToolResult =>
  answer(said, status === 'refused')

async function start(bridge: Bridge, params: unknown, call: Call): Promise<HarnessToolResult> {
  const tasks = list(member(params, 'tasks')).map(taskFrom)
  const known = tasks.flatMap((task) => task ?? [])
  if (known.length === 0 || known.length < tasks.length) {
    return answer(
      'Nothing was started. Give each task kind, title, question and deliverable.',
      true
    )
  }
  const background = member(params, 'background') === true
  const first = await started(bridge, { tasks: known, background }, call)
  return told(
    background || first.status !== 'running' ? first : await finished(bridge, first.id, call)
  )
}

function failed(error: unknown): HarnessToolResult {
  if (!(error instanceof HarnessBridgeError)) {
    throw error
  }
  switch (error.code) {
    case 'invalid':
      return answer(
        'Nothing was started: a task is outside its limits. Use at most 4 tasks, 16 paths, 15 minutes and 5 dollars each.',
        true
      )
    case 'disconnected':
    case 'expired':
      // An error on purpose: Quirky then keeps the results for the next message.
      return answer(
        `Quirky lost contact with this chat. Results that were on their way come with the person’s next message. ${ALONE}`,
        true
      )
    default:
      return answer(`Quirky can’t delegate here now. ${ALONE}`, true)
  }
}

/** Lets the agent hand bounded tasks to specialists. Quirky runs them in sessions of their own and
 *  holds each to its tools, files, time and budget; this only asks and waits. */
export const delegation = defineHarnessModule({
  id: 'delegation',
  start(bridge) {
    bridge.onTurnedOff(() => bridge.showStatus(null))
    bridge.offerTool({
      name: TOOL,
      label: 'Delegate',
      description:
        'Hand one to four bounded tasks to specialists that run side by side in sessions of their own. They can’t see this chat, use a shell or delegate further, and never get a tool you don’t have. You stay responsible for the result. Edits come back as patches, with their conflicts listed first.',
      promptSnippet: 'Delegate bounded investigations, independent reviews or isolated edits',
      promptGuidelines: [
        'Use delegate only when a second pair of eyes or work side by side is worth its cost. Do small things yourself.',
        'Never call your own check of your own work an independent review. If a delegated review is missing, say so to the person.'
      ],
      parameters: PARAMETERS,
      onNameTaken: () =>
        bridge.showStatus(`Delegation is off: another tool here is already named ${TOOL}`),
      execute: async (params, call) => {
        const { toolCallId, signal } = call
        const id = text(member(params, 'delegation')) ?? null
        try {
          switch (member(params, 'action')) {
            case 'results':
              return told(await finished(bridge, id, call))
            case 'stop':
              return id === null
                ? answer('Name the delegation to stop.', true)
                : told(
                    await bridge.request(
                      'stop',
                      { callId: toolCallId, id, taskId: text(member(params, 'task')) ?? null },
                      { timeoutMs: ANSWER_MS, signal }
                    )
                  )
            default:
              return await start(bridge, params, call)
          }
        } catch (error) {
          if (signal?.aborted) {
            // The person stopped the agent, so what this call started and waits for stops too.
            void bridge
              .request(
                'stop',
                { callId: toolCallId, id: null, taskId: null },
                { timeoutMs: ANSWER_MS }
              )
              .catch(() => {})
          }
          return failed(error)
        }
      }
    })
  }
})
