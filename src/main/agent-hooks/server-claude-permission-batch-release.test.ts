import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _internals } from './server'
import {
  disposeHookRig,
  hookPoster,
  paneRow,
  startHookServer
} from './server-hook-rig.test-fixture'
import capture from '../claude/__fixtures__/claude-self-denied-permission-hooks.json'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({
  getCohortAtEmit: () => ({ nth_repo_added: 2 })
}))

beforeEach(() => _internals.resetCachesForTests())

afterEach(() => {
  disposeHookRig()
  vi.restoreAllMocks()
})

type HookEvent = Record<string, unknown>

async function replayToRow(events: readonly HookEvent[]) {
  const server = await startHookServer()
  const post = hookPoster(server)
  const states: string[] = []
  for (const event of events) {
    await post(event)
    states.push(`${String(event.hook_event_name)}:${paneRow(server)?.state}`)
  }
  return { states, row: paneRow(server) }
}

async function replay(events: readonly HookEvent[]): Promise<string[]> {
  return (await replayToRow(events)).states
}

const agent = (id: string) => ({ agent_id: id, agent_type: 'general-purpose' })
const childA = agent('agent-a')
const childB = agent('agent-b')
const work = { hook_event_name: 'UserPromptSubmit', prompt: 'work' }
const spawn = (child: HookEvent) => ({ hook_event_name: 'SubagentStart', ...child })
const elicitation = { hook_event_name: 'Elicitation', mcp_server_name: 'srv', mode: 'form' }

function toolCall(tool_name: string, tool_input: HookEvent, tool_use_id: string, owner = {}) {
  const fields = { tool_name, tool_input, tool_use_id }
  return {
    fields,
    pre: { hook_event_name: 'PreToolUse', ...fields, ...owner },
    request: { hook_event_name: 'PermissionRequest', tool_name, tool_input, ...owner },
    post: { hook_event_name: 'PostToolUse', ...fields, ...owner },
    batch: { hook_event_name: 'PostToolBatch', tool_calls: [fields], ...owner }
  }
}

const bash = (command: string, id: string, owner = {}) => toolCall('Bash', { command }, id, owner)
const read = (file_path: string, id: string, owner = {}) =>
  toolCall('Read', { file_path }, id, owner)

const lead = bash('touch lead', 'toolu-lead')
const callA = bash('touch a', 'toolu-a', childA)
const callB = bash('touch b', 'toolu-b', childB)
const ls = bash('ls', 'toolu-ls')
const denialB = [callB.pre, callB.request, callB.batch]
const question = {
  hook_event_name: 'PreToolUse',
  tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question: 'Which file?', options: [{ label: 'a' }] }] },
  tool_use_id: 'toolu-q'
}

function captured(
  events: readonly HookEvent[],
  eventName: string,
  matches: (event: HookEvent) => boolean = () => true
): HookEvent {
  const found = events.find((event) => event.hook_event_name === eventName && matches(event))
  if (!found) {
    throw new Error(`capture has no ${eventName}`)
  }
  return found
}

/** The captured story up to and including its first `eventName`. */
function through(events: readonly HookEvent[], eventName: string): HookEvent[] {
  return events.slice(0, events.findIndex((event) => event.hook_event_name === eventName) + 1)
}

const fromChild = (event: HookEvent) => 'agent_id' in event
const childBatchEnd = captured(capture.childDenied, 'PostToolBatch', fromChild)

function fortyReadsUnderOpenLeadPrompt(): HookEvent[] {
  const reads = Array.from({ length: 40 }, (_, index) =>
    read(`/tmp/file-${index}`, `toolu-read-${index}`, childA)
  )
  return [
    work,
    lead.pre,
    lead.request,
    ...reads.map((call) => call.pre),
    reads[39].request,
    { hook_event_name: 'PostToolBatch', tool_calls: reads.map((call) => call.fields), ...childA }
  ]
}

const longBatchSiblings = Array.from(
  { length: 20 },
  (_, index) => read(`/tmp/file-${index}`, `toolu-read-${index}`).fields
)

type Story = { name: string; events: HookEvent[]; tail: string[] }

const WAITING = 'PostToolBatch:waiting'
const WORKING = 'PostToolBatch:working'

const stories: Story[] = [
  {
    name: "keeps the pane waiting when a subagent's request ends while the lead's own prompt is open",
    events: [work, lead.pre, lead.request, spawn(childA), callA.pre, callA.request, callA.batch],
    tail: [WAITING]
  },
  {
    name: "keeps the pane waiting when one subagent's request ends while another's prompt is open",
    events: [work, spawn(childA), spawn(childB), callA.pre, callA.request, ...denialB],
    tail: [WAITING]
  },
  {
    name: 'keeps a subagent prompt while the lead works and another subagent request ends',
    events: [
      work,
      callA.pre,
      callA.request,
      callB.pre,
      callB.request,
      ls.pre,
      callB.batch,
      ls.post
    ],
    tail: [WAITING, 'PostToolUse:waiting']
  },
  {
    name: "ends a subagent's self-denied wait after an earlier subagent stopped with its prompt open",
    events: [
      work,
      spawn(childA),
      callA.pre,
      callA.request,
      { hook_event_name: 'SubagentStop', ...childA },
      spawn(childB),
      ...denialB
    ],
    tail: [WORKING]
  },
  {
    // The card shows the newest prompt, as on main; showing each open prompt's card is the follow-up.
    name: "keeps the pane waiting on the lead's unanswered question when a subagent's request ends",
    events: [work, question, callA.pre, callA.request, callA.batch],
    tail: [WAITING]
  },
  {
    name: "keeps the lead's open prompt however many subagent calls follow it",
    events: fortyReadsUnderOpenLeadPrompt(),
    tail: [WAITING]
  },
  {
    name: "keeps an open MCP dialog when a subagent's self-denied request ends",
    events: [
      work,
      spawn(childA),
      { ...elicitation, elicitation_id: 'elicit-1' },
      callA.pre,
      callA.request,
      callA.batch,
      ls.pre
    ],
    tail: [WAITING, 'PreToolUse:waiting']
  },
  {
    name: "keeps a request whose call was never seen when another subagent's request ends",
    events: [callA.request, ...denialB],
    tail: [WAITING]
  },
  {
    name: "ends a subagent's self-denied wait when the listener has no earlier record of the lead",
    events: [callA.pre, callA.request, callA.batch],
    tail: ['PermissionRequest:waiting', WORKING]
  },
  {
    name: "keeps the lead's wait when a background subagent's batch ends",
    events: [...through(capture.leadDenied, 'PermissionRequest'), childBatchEnd],
    tail: [WAITING]
  },
  {
    name: "keeps a background subagent's wait when the lead's batch ends",
    events: [
      ...through(capture.childDenied, 'PermissionRequest'),
      captured(capture.childDenied, 'PostToolBatch', (event) => !fromChild(event))
    ],
    tail: [WAITING]
  },
  {
    name: 'keeps a newer prompt when an earlier batch from the same agent arrives late',
    events: [work, lead.pre, lead.request, bash('ls', 'toolu-earlier').batch],
    tail: [WAITING]
  },
  {
    name: 'keeps an open MCP dialog when a batch ends',
    events: [work, elicitation, ls.batch],
    tail: [WAITING]
  },
  {
    name: 'keeps a finished turn when a batch ends',
    events: [work, { hook_event_name: 'Stop' }, ls.batch],
    tail: ['PostToolBatch:done']
  },
  {
    name: 'keeps a wait whose request it cannot name',
    events: [work, ls.request, ls.batch],
    tail: [WAITING]
  },
  {
    name: 'keeps an MCP dialog that follows a permission when the permission ends',
    events: [work, lead.pre, lead.request, elicitation, lead.batch],
    tail: [WAITING]
  },
  {
    name: "does not reopen a finished turn when a subagent's batch arrives late",
    events: [...through(capture.childDenied, 'Stop'), childBatchEnd],
    tail: ['PostToolBatch:done']
  },
  {
    name: 'settles the first request of a batch longer than the replay history bound',
    events: [
      work,
      lead.pre,
      lead.request,
      { hook_event_name: 'PostToolBatch', tool_calls: [lead.fields, ...longBatchSiblings] }
    ],
    tail: [WORKING]
  }
]

const sibling = read('/tmp/sibling', 'toolu-sibling', childA)
const childC = agent('agent-c')
const unidentifiedWaits: Story[] = [
  {
    name: 'keeps an unanswered MCP dialog when a result without an id arrives twice',
    events: [
      work,
      spawn(childB),
      elicitation,
      elicitation,
      { hook_event_name: 'ElicitationResult', mcp_server_name: 'srv' },
      { hook_event_name: 'ElicitationResult', mcp_server_name: 'srv' },
      ...denialB
    ],
    tail: [WAITING]
  },
  {
    name: "keeps one server's MCP dialog when another server answers a dialog with the same id",
    events: [
      work,
      spawn(childB),
      { hook_event_name: 'Elicitation', mcp_server_name: 'one', elicitation_id: 'e-1' },
      { hook_event_name: 'Elicitation', mcp_server_name: 'two', elicitation_id: 'e-1' },
      { hook_event_name: 'ElicitationResult', mcp_server_name: 'one', elicitation_id: 'e-1' },
      ...denialB
    ],
    tail: [WAITING]
  },
  {
    name: 'ends a wait whose call was never seen when the user approves the request',
    events: [work, spawn(childA), callA.request, callA.request, callA.post],
    tail: ['PermissionRequest:waiting', 'PostToolUse:working']
  },
  {
    name: "keeps a request whose call was never seen after the same agent's matching tool finishes",
    events: [
      work,
      spawn(childA),
      spawn(childB),
      read('/tmp/a', 'unused', childA).request,
      sibling.pre,
      sibling.post,
      sibling.batch,
      ...denialB
    ],
    tail: [WAITING]
  },
  {
    name: "keeps the lead's open prompt when a task notification arrives before a subagent's request ends",
    events: [
      work,
      spawn(childB),
      lead.pre,
      lead.request,
      {
        hook_event_name: 'UserPromptSubmit',
        prompt:
          '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>'
      },
      ...denialB
    ],
    tail: [WAITING]
  },
  {
    name: "keeps the lead's open prompt when another agent reports a result under the same id",
    events: [
      work,
      spawn(childB),
      spawn(childC),
      lead.pre,
      lead.request,
      { ...lead.post, ...childC },
      ...denialB
    ],
    tail: [WAITING]
  }
]

describe('Claude permission wait that Claude denies itself', () => {
  it("ends the lead's wait when its tool batch ends", async () => {
    expect(await replay(capture.leadDenied)).toEqual([
      'SessionStart:done',
      'UserPromptSubmit:working',
      'PreToolUse:working',
      'PostToolUse:working',
      'PreToolUse:working',
      'PermissionRequest:waiting',
      'PostToolBatch:working',
      'PreToolUse:working',
      'PostToolUse:working',
      'PostToolBatch:working',
      'Stop:done',
      'SessionEnd:done'
    ])
  })

  it("ends a subagent's wait only when that subagent's batch ends", async () => {
    expect(await replay(capture.childDenied)).toEqual([
      'SessionStart:done',
      'UserPromptSubmit:working',
      'PreToolUse:working',
      'SubagentStart:working',
      'PreToolUse:working',
      'PermissionRequest:waiting',
      // A sibling call in the same batch must not clear the prompt.
      'PreToolUse:waiting',
      'PostToolUse:waiting',
      'PostToolBatch:working',
      'SubagentStop:working',
      'PostToolUse:working',
      'PostToolBatch:working',
      'Stop:done',
      'SessionEnd:done'
    ])
  })

  it('ends a wait for one of several parallel calls whose hooks interleave', async () => {
    for (const events of [capture.leadParallelReads, capture.childParallelReads]) {
      const states = await replay(events)
      const batchEnd = events.findIndex((event) => event.hook_event_name === 'PostToolBatch')
      expect(states[batchEnd - 1]).not.toBe('PostToolBatch:working')
      expect(states[batchEnd]).toBe('PostToolBatch:working')
    }
  })

  it("keeps a subagent's prompt after its sibling call finishes and the lead works on", async () => {
    const finished = read('/home/dev/project/z.ts', 'toolu-z', childA)
    const prompted = read('/private/tmp/outside-x', 'toolu-x', childA)
    const states = await replay([
      work,
      spawn(childA),
      finished.pre,
      prompted.pre,
      prompted.request,
      finished.post,
      ls.pre
    ])
    expect(states.slice(-3)).toEqual([
      'PermissionRequest:waiting',
      'PostToolUse:waiting',
      'PreToolUse:waiting'
    ])
  })

  it.each(stories)('$name', async ({ events, tail }) => {
    expect((await replay(events)).slice(-tail.length)).toEqual(tail)
  })

  it('keeps an unanswered question with its card when a batch ends', async () => {
    const { states, row } = await replayToRow([work, question, ls.batch])
    expect(states.at(-1)).toBe(WAITING)
    expect(row?.interactivePrompt).toContain('Which file?')
  })

  describe('with a wait Quirky cannot identify', () => {
    it.each(unidentifiedWaits)('$name', async ({ events, tail }) => {
      expect((await replay(events)).slice(-tail.length)).toEqual(tail)
    })
  })
})
